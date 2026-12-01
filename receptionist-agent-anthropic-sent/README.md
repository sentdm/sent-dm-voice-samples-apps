# Sent AI receptionist (Voice Agents + Anthropic)

A minimal Node.js server that answers after-hours calls for a dental clinic using [Sent Voice Agents](https://docs.sent.dm/start/guides/voice-agents) and Anthropic Claude.

It connects outbound over WebSocket to `wss://voice.sent.dm/v1/agents/connect` (the `sent.voice.v1` protocol), so **no browser, SIP trunk, or public tunnel is needed**. Sent handles speech-to-text, turn detection, and text-to-speech; this script receives transcripts (`user.said`), decides what to do with structured Claude outputs, and sends back `agent.say` or `tool.call` frames (`transfer` / `hangup`).

## What it does

- Looks up the caller's upcoming appointment in `bookings.mjs` (an in-memory stand-in for your calendar API)
- Moves the appointment to an open slot and texts a confirmation via `POST /v3/messages`
- Transfers emergency calls to an on-call phone number via the `transfer` tool
- Ends the call politely via the `hangup` tool

## Prerequisites

- [Node.js](https://nodejs.org/) 22+ and [pnpm](https://pnpm.io/installation)
- A Sent account with a [Voice Agent](https://docs.sent.dm/start/guides/voice-agents) bound to one of your voice numbers (with a greeting configured on the agent)
- An approved Sent messaging template with a `when` parameter for appointment confirmation texts
- An Anthropic API key

## Run it

```sh
pnpm install
cp .env.example .env
```

Fill in `.env` with your `SENT_API_KEY`, `SENT_AGENT_ID`, `ANTHROPIC_API_KEY`, `ON_CALL_NUMBER`, and `CONFIRM_TEMPLATE_ID`. To test rescheduling with your own phone number, update the phone number in `bookings.mjs`.

Then start the agent:

```sh
pnpm start
```

When it connects, you should see:

```text
connected to Sent, protocol 1
```

Call the Sent number bound to your voice agent to test it.

## Files

| File | Role |
| --- | --- |
| `agent.mjs` | WebSocket client for Sent Voice Agents (`sent.voice.v1`), Claude structured decision loop, transfer/hangup tools, and confirmation SMS |
| `bookings.mjs` | In-memory appointment store — replace with your own calendar or booking API |

## Resources

- [Sent Voice Agents guide](https://docs.sent.dm/start/guides/voice-agents)
- [Sent Voice Agent protocol reference](https://docs.sent.dm/reference/api/voice-agent-protocol)
