import { describe, it, expect } from 'vitest';
import { isOpenAt, localParts, toMinutes } from '../src/lib/openingHours.js';

const IST = 'Asia/Kolkata'; // UTC+05:30, no daylight saving
// 1 Dec 2026 is a Tuesday. These are UTC instants; IST = UTC + 5:30.
const at = (iso) => new Date(iso);

const canteen = {
  hours: [1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '07:30', close: '20:00' })),
  holidays: [],
};
const nightCanteen = {
  hours: [{ day: 2, open: '22:00', close: '06:00' }], // Tue 22:00 → Wed 06:00
  holidays: [],
};

describe('helpers', () => {
  it('toMinutes', () => {
    expect(toMinutes('07:30')).toBe(450);
    expect(toMinutes('00:00')).toBe(0);
  });

  it('localParts converts a UTC instant into the org timezone', () => {
    // 2026-12-01 02:00 UTC = 07:30 IST, Tuesday
    expect(localParts(at('2026-12-01T02:00:00Z'), IST)).toEqual({
      day: 2,
      minutes: 450,
      date: '2026-12-01',
    });
  });

  it('the date can differ from UTC: 20:00 UTC Mon is already Tuesday in India', () => {
    expect(localParts(at('2026-11-30T20:00:00Z'), IST)).toMatchObject({
      day: 2,
      date: '2026-12-01',
    });
  });
});

describe('isOpenAt', () => {
  it('open at 07:30 sharp, closed at 20:00 sharp (close is exclusive)', () => {
    expect(isOpenAt(canteen, at('2026-12-01T02:00:00Z'), IST)).toBe(true); // 07:30 IST
    expect(isOpenAt(canteen, at('2026-12-01T01:59:00Z'), IST)).toBe(false); // 07:29 IST
    expect(isOpenAt(canteen, at('2026-12-01T14:30:00Z'), IST)).toBe(false); // 20:00 IST
  });

  it('uses the ORG timezone, not the server clock', () => {
    // 09:00 UTC = 14:30 IST (open) but 04:00 in New York (closed)
    const instant = at('2026-12-01T09:00:00Z');
    expect(isOpenAt(canteen, instant, IST)).toBe(true);
    expect(isOpenAt(canteen, instant, 'America/New_York')).toBe(false);
  });

  it('closed on Sunday (no window that day)', () => {
    expect(isOpenAt(canteen, at('2026-11-29T06:00:00Z'), IST)).toBe(false); // Sun 11:30 IST
  });

  it('overnight window: open late Tuesday AND early Wednesday, closed in between', () => {
    expect(isOpenAt(nightCanteen, at('2026-12-01T17:00:00Z'), IST)).toBe(true); // Tue 22:30
    expect(isOpenAt(nightCanteen, at('2026-12-01T21:30:00Z'), IST)).toBe(true); // Wed 03:00
    expect(isOpenAt(nightCanteen, at('2026-12-02T00:30:00Z'), IST)).toBe(false); // Wed 06:00
    expect(isOpenAt(nightCanteen, at('2026-12-01T10:00:00Z'), IST)).toBe(false); // Tue 15:30
  });

  it('holidays close the whole local day', () => {
    const v = { ...canteen, holidays: ['2026-12-01'] };
    expect(isOpenAt(v, at('2026-12-01T06:00:00Z'), IST)).toBe(false);
    expect(isOpenAt(v, at('2026-12-02T06:00:00Z'), IST)).toBe(true);
  });

  it('a vendor with no hours is never open', () => {
    expect(isOpenAt({ hours: [], holidays: [] }, at('2026-12-01T06:00:00Z'), IST)).toBe(false);
  });
});
