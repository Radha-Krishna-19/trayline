// ─────────────────────────────────────────────────────────────────────────────
// "Is this kitchen open right now?" in the ORG's timezone.
//
// Times are stored as local wall-clock strings ("07:30") plus the org's IANA
// timezone ("Asia/Kolkata"), because that's how a canteen thinks about hours.
// The server itself may run in UTC (Render does), so we never use the
// server's local time: we convert "now" into the org's timezone first.
//
// A window whose close is before its open runs past midnight:
//   { day: 1 (Mon), open: "22:00", close: "06:00" } = Mon 22:00 → Tue 06:00
// ─────────────────────────────────────────────────────────────────────────────

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** "HH:MM" → minutes since midnight. "07:30" → 450 */
export function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/**
 * The wall-clock view of an instant in a timezone.
 * @returns {{ day: number, minutes: number, date: string }} date = "YYYY-MM-DD"
 */
export function localParts(instant, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  return {
    day: WEEKDAYS[parts.weekday],
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
    date: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

/**
 * Is the vendor open at this instant?
 * @param {{ hours: { day: number, open: string, close: string }[], holidays: string[] }} vendor
 * @param {Date} instant
 * @param {string} timeZone the org's IANA timezone
 */
export function isOpenAt(vendor, instant, timeZone) {
  const { day, minutes, date } = localParts(instant, timeZone);
  if (vendor.holidays.includes(date)) return false; // closed the whole calendar day
  const yesterday = (day + 6) % 7;

  return vendor.hours.some((w) => {
    const open = toMinutes(w.open);
    const close = toMinutes(w.close);
    if (open < close) {
      // Normal window inside one day.
      return w.day === day && minutes >= open && minutes < close;
    }
    // Overnight window: the evening part today, or the early-morning part
    // of a window that opened yesterday.
    return (w.day === day && minutes >= open) || (w.day === yesterday && minutes < close);
  });
}
