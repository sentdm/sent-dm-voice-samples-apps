import WebSocket from "ws";
import Anthropic from "@anthropic-ai/sdk";
import { findAppointment, openSlots, moveAppointment } from "./bookings.mjs";

const env = process.env;
const VOICE_URL = env.SENT_VOICE_URL ?? "wss://voice.sent.dm/v1/agents/connect";
const API_URL = env.SENT_API_URL ?? "https://api.sent.dm";
const MODEL = env.MODEL ?? "claude-opus-5-5";
const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY
const sessions = new Map();

// The only shape the model may answer with. The API enforces it.
const decision = {
  type: "object",
  properties: {
    say: { type: "string" },
    action: { type: "string", enum: ["none", "move", "transfer", "hangup"] },
    slot: { type: "string" },
  },
  required: ["say", "action", "slot"],
  additionalProperties: false,
};

function connect() {
  const ws = new WebSocket(`${VOICE_URL}?agent_id=${env.SENT_AGENT_ID}`, "sent.voice.v1", {
    headers: { Authorization: `Bearer ${env.SENT_API_KEY}` },
  });
  const send = (frame) => ws.send(JSON.stringify(frame));

  ws.on("message", async (data, isBinary) => {
    if (isBinary) return; // text sessions only
    const frame = JSON.parse(data.toString());
    const id = frame.session_id;

    switch (frame.type) {
      case "ping":
        return send({ type: "pong", ts: frame.ts });

      case "connection.ready":
        return console.log(`connected to Sent, protocol ${frame.protocol_version}`);

      case "session.start": {
        console.log(`call ${id} from ...${frame.from.value.slice(-4)}`);
        const s = { caller: frame.from.value, appointment: null, history: [] };
        // Turns run one at a time per call, in the order the caller spoke them.
        s.queue = findAppointment(s.caller).then((a) => (s.appointment = a));
        sessions.set(id, s);
        return; // the greeting is set on the agent, so Sent speaks first
      }

      case "user.said": {
        console.log(`  caller${frame.correction ? " (corrected)" : ""}: ${frame.text}`);
        const s = sessions.get(id);
        if (!s) return;
        if (s.toolInFlight) return console.log(`  (ignored: ${s.toolInFlight} in flight)`);
        s.queue = s.queue
          .then(() => takeTurn(send, id, s, frame))
          .catch((err) => {
            console.error(err);
            send({ type: "agent.say", session_id: id, text: "Sorry, could you say that again?" });
          });
        return;
      }

      case "tool.result": {
        console.log(`  tool ${frame.call_ref}: ${frame.ok ? "ok" : "failed"}`);
        const s = sessions.get(id);
        if (s) s.toolInFlight = null;
        if (!frame.ok) {
          send({
            type: "agent.say", session_id: id,
            text: "I couldn't reach the dentist on call. I've flagged your call and the team will phone you first thing in the morning.",
          });
        }
        return;
      }

      case "session.end":
        console.log(`call ${id} ended: ${frame.reason}`);
        sessions.delete(id);
        return;
    }
  });

  // Calls in flight go to the agent's fallback number if we don't come back in time.
  ws.on("close", () => setTimeout(connect, 1000));
  ws.on("error", (err) => console.error(err.message));
}

async function takeTurn(send, id, s, frame) {
  if (frame.correction) {
    send({ type: "agent.clear", session_id: id });
    const last = s.history.findLastIndex((m) => m.role === "user");
    if (last >= 0) s.history.splice(last);
  }
  s.history.push({ role: "user", content: frame.text });

  const turn = await decide(s);
  let say = turn.say;
  if (turn.action === "move") {
    const before = s.appointment?.when;
    const moved = await moveAppointment(s.caller, turn.slot);
    if (moved) {
      s.appointment = moved;
      s.moved = { from: before, to: moved.when }; // the model must know what it already did
      await textConfirmation(s.caller, moved.when);
    } else {
      say = "Sorry, that time was just taken. Shall I read you the open slots again?";
    }
  }
  s.history.push({ role: "assistant", content: say });
  console.log(`  agent: ${say}`);
  send({ type: "agent.say", session_id: id, text: say });

  // A tool runs after the speech queued before it, so the caller hears us first.
  if (turn.action === "transfer") {
    s.toolInFlight = "transfer";
    send({
      type: "tool.call", session_id: id, call_ref: `transfer-${Date.now()}`,
      name: "transfer", arguments: { to: { kind: "number", value: env.ON_CALL_NUMBER } },
    });
  }
  if (turn.action === "hangup") {
    s.toolInFlight = "hangup";
    send({ type: "tool.call", session_id: id, call_ref: `hangup-${Date.now()}`, name: "hangup", arguments: {} });
  }
}

async function decide(s) {
  const slots = await openSlots();
  const system = [
    "You answer the phone for Northside Dental after hours. Your words are spoken aloud: keep them short.",
    "You can do three things: move the caller's next appointment to an open slot,",
    "put them through to the dentist on call if they describe an emergency (severe pain, swelling, bleeding, a knocked-out tooth),",
    "or end the call politely. For anything else, say the front desk opens at 8 AM.",
    `Caller's next appointment: ${s.appointment?.when ?? "none on file"}.`,
    s.moved && `Earlier in this call you moved it from ${s.moved.from} to ${s.moved.to} and the caller was texted. That is done; do not revisit it.`,
    `Open slots: ${slots.join("; ")}.`,
    "Fill in say (what to speak), action (none, move, transfer or hangup) and slot (empty unless action is move).",
    'Use "move" only after the caller has agreed to one of the open slots, and copy the slot exactly.',
  ].filter(Boolean).join("\n");

  const res = await anthropic.beta.messages.create({
    model: MODEL,
    max_tokens: 4096, // thinking counts against this even though it is not returned
    system,
    messages: s.history,
    output_config: { effort: "low", format: { type: "json_schema", schema: decision } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default", // if a safety classifier declines, Anthropic retries on another model
  });
  if (res.stop_reason === "refusal") throw new Error("the model declined this turn");
  const text = res.content.find((b) => b.type === "text")?.text;
  if (!text) throw new Error(`no reply text (stop_reason: ${res.stop_reason})`);
  return JSON.parse(text);
}

async function textConfirmation(to, when) {
  const res = await fetch(`${API_URL}/v3/messages`, {
    method: "POST",
    headers: { "x-api-key": env.SENT_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      to: [to],
      template: { id: env.CONFIRM_TEMPLATE_ID, parameters: { when } },
    }),
  });
  if (!res.ok) console.error(`confirmation text refused: ${res.status}`);
  else console.log(`  text sent: ${when}`);
}

connect();
