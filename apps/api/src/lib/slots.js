import { localParts, toMinutes } from './openingHours.js';
import { addDays, zonedToUtc } from './zonedTime.js';

// ─────────────────────────────────────────────────────────────────────────────
// Pickup slots for TODAY (pre-ordering for tomorrow is v2).
//
// A vendor open 11:30–14:00 with 10-minute slots has slots at 11:30, 11:40, …,
// 13:50. A slot is bookable if it starts at least `minLeadMinutes` from now
// (the kitchen needs time to cook). Capacity is checked separately, atomically.
//
// "Today" includes an overnight window that opened YESTERDAY and is still
// running (e.g. at 01:00, the 22:00→06:00 night canteen still has slots).
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {{ hours, holidays, slotMinutes, minLeadMinutes }} vendor
 * @param {Date} now
 * @param {string} timeZone
 * @returns {{ start: Date, end: Date }[]} bookable slot times (capacity not checked)
 */
export function upcomingSlots(vendor, now, timeZone) {
  const today = localParts(now, timeZone);
  const yesterdayDate = addDays(today.date, -1);
  const yesterdayDay = (today.day + 6) % 7;
  const earliest = now.getTime() + vendor.minLeadMinutes * 60_000;
  const step = vendor.slotMinutes;
  const slots = [];

  const addWindow = (date, w) => {
    if (vendor.holidays.includes(date)) return;
    const open = toMinutes(w.open);
    let close = toMinutes(w.close);
    if (close <= open) close += 24 * 60; // overnight: close is tomorrow
    for (let t = open; t + step <= close; t += step) {
      const start = zonedToUtc(date, t, timeZone);
      if (start.getTime() >= earliest) {
        slots.push({ start, end: new Date(start.getTime() + step * 60_000) });
      }
    }
  };

  for (const w of vendor.hours) {
    const overnight = toMinutes(w.close) <= toMinutes(w.open);
    if (w.day === yesterdayDay && overnight) addWindow(yesterdayDate, w); // still running
    if (w.day === today.day) addWindow(today.date, w);
  }
  return slots.sort((a, b) => a.start - b.start);
}

/** Is `slotStart` exactly one of the vendor's bookable slots right now? */
export function isBookableSlot(vendor, slotStart, now, timeZone) {
  const t = slotStart.getTime();
  return upcomingSlots(vendor, now, timeZone).some((s) => s.start.getTime() === t);
}
