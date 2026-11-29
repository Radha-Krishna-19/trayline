// Convert a LOCAL wall-clock time in a timezone into a real instant (UTC).
//   zonedToUtc('2026-12-01', 750, 'Asia/Kolkata') → 2026-12-01T07:00:00Z  (12:30 IST)
// No library: we measure the timezone's offset with Intl and subtract it.

/** How many minutes the timezone is ahead of UTC at this instant (IST → 330). */
function offsetMinutes(instant, timeZone) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(instant)
      .map((x) => [x.type, x.value]),
  );
  const asIfUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asIfUtc - instant.getTime()) / 60_000);
}

/**
 * @param {string} date local calendar date "YYYY-MM-DD"
 * @param {number} minutes minutes after local midnight (may exceed 1440 for "next day")
 * @param {string} timeZone IANA name
 * @returns {Date}
 */
export function zonedToUtc(date, minutes, timeZone) {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, minutes); // pretend the local time is UTC…
  const first = offsetMinutes(new Date(guess), timeZone);
  let result = guess - first * 60_000; // …then shift by the real offset
  // Daylight-saving edge: the offset can change between the guess and the result.
  const second = offsetMinutes(new Date(result), timeZone);
  if (second !== first) result = guess - second * 60_000;
  return new Date(result);
}

/** "YYYY-MM-DD" ± n days (pure calendar arithmetic, no timezone). */
export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
