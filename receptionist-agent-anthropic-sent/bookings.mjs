// Stand-in for the clinic's booking system. Swap for your real calendar API.
const appointments = new Map([
  ["+12125550142", { id: "apt_1", when: "Thursday at 9:00 AM" }],
]);
const free = ["Thursday at 4:30 PM", "Friday at 8:00 AM", "Friday at 11:30 AM"];

export async function findAppointment(phone) {
  return appointments.get(phone) ?? null;
}

export async function openSlots() {
  return [...free];
}

export async function moveAppointment(phone, slot) {
  const appt = appointments.get(phone);
  const i = free.indexOf(slot);
  if (!appt || i === -1) return null;
  free.splice(i, 1, appt.when);
  appt.when = slot;
  return appt;
}
