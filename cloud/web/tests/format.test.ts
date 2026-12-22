import { test, expect } from 'vitest';
import { whenAt, whenFull } from '../src/lib/format';

const at = (iso: string) => new Date(iso);
// Tuesday 22 December 2026, 10:00 in Zurich.
const now = at('2026-12-22T09:00:00Z');
const zurich = (iso: string) => whenAt(at(iso), 'Europe/Zurich', now, 'en-GB');

test.each([
    ['later the same day, the time alone', '2026-12-22T15:30:00Z', '16:30'],
    ['earlier the same day, the time alone too', '2026-12-22T06:00:00Z', '07:00'],
    ['the next day, “tomorrow”', '2026-12-23T07:15:00Z', 'tomorrow 08:15'],
    ['the day before, “yesterday”', '2026-12-21T15:30:00Z', 'yesterday 16:30'],
    ['in the coming week, the weekday', '2026-12-28T15:30:00Z', 'Mon 16:30'],
    ['further in the year, the month and day', '2026-12-31T15:30:00Z', '31 Dec, 16:30'],
    ['earlier in the year, the month and day', '2026-12-18T15:30:00Z', '18 Dec, 16:30'],
    ['in another year, the whole date', '2027-01-05T15:30:00Z', '5 Jan 2027, 16:30'],
] as const)('%s', (_name, iso, written) => {
    expect(zurich(iso)).toBe(written);
});

test('days are counted where the viewer is, not in UTC', () => {
    // 23:30 UTC on the 22nd is already the 23rd in Zurich.
    expect(zurich('2026-12-22T23:30:00Z')).toBe('tomorrow 00:30');
    expect(whenAt(at('2026-12-22T23:30:00Z'), 'UTC', now, 'en-GB')).toBe('23:30');
});

test('no moment is a dash, and the full form keeps the year', () => {
    expect(whenAt(null, 'UTC', now, 'en-GB')).toBe('—');
    expect(whenFull(at('2026-12-22T15:30:00Z'), 'Europe/Zurich', 'en-GB')).toBe('22 Dec 2026, 16:30');
});
