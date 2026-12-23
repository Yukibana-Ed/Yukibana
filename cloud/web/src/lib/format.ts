/** How the pages write times and sizes. One place, so every page says a
 *  date the same way. */

/** The day `d` falls on in `zone`, as a count of days: two moments are on
 *  the same day there when these are equal, and tomorrow is one more. */
function dayIn(d: Date, zone: string): number {
    // en-CA writes the date as 2026-12-22, whatever the viewer's locale.
    const [y = 0, m = 1, day = 1] = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d).split('-').map(Number);
    return Date.UTC(y, m - 1, day) / 86_400_000;
}

/** `when`, in `locale` (the viewer's when undefined), read at `now`: for the
 *  tests, which cannot depend on the host's locale or clock. */
export function whenAt(d: Date | null, zone: string, now: Date, locale: string | undefined): string {
    if (d === null) return '—';
    const at = new Date(d);
    const time = at.toLocaleTimeString(locale, { timeStyle: 'short', timeZone: zone });
    const days = dayIn(at, zone) - dayIn(now, zone);
    if (days === 0) return time;
    if (days === 1) return `tomorrow ${time}`;
    if (days === -1) return `yesterday ${time}`;
    if (days > 1 && days < 7) return at.toLocaleString(locale, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: zone });
    const sameYear = new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric' });
    if (sameYear.format(at) === sameYear.format(now)) return at.toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone });
    return whenFull(at, zone, locale);
}

/** A moment in the viewer's locale and in `zone`, to the minute, as short as
 *  it can be read without doubt from `now` (by default, the present): the
 *  time alone on the same day ("16:30"), "tomorrow 16:30" and "yesterday
 *  16:30" either side of it, the weekday in the coming week ("Wed 16:30"),
 *  the month and day in the same year ("Dec 28, 16:30"), the whole date
 *  beyond ("Jan 5, 2027, 16:30"); a dash for none. Reading "Deadline:
 *  16:30" beats reading the year of today (decided 2026-12-22). Seconds are
 *  noise on a deadline. Days are counted in `zone`. Pages pass `viewer.zone`
 *  (#lib/viewer.svelte), never nothing: the runtime's own zone is the
 *  Worker's on a first load and the browser's afterwards. Where a moment
 *  must be read on its own, out of the present (a `title`, a record), use
 *  `whenFull`. */
export const when = (d: Date | null, zone: string, now: Date = new Date()): string => whenAt(d, zone, now, undefined);

/** `day`, in `locale` (the viewer's when undefined), read at `now`: for the tests. */
export function dayAt(d: Date, zone: string, now: Date, locale: string | undefined): string {
    const at = new Date(d);
    const days = dayIn(at, zone) - dayIn(now, zone);
    const date = at.toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric', timeZone: zone });
    if (days === 0) return `Today, ${date}`;
    if (days === 1) return `Tomorrow, ${date}`;
    const sameYear = new Intl.DateTimeFormat('en', { timeZone: zone, year: 'numeric' });
    return sameYear.format(at) === sameYear.format(now)
        ? capitalise(date)
        : capitalise(at.toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: zone }));
}

const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The day `d` falls on, on its own, for a heading over times of that day:
 *  "Today, Wednesday 23 December", "Tomorrow, …", the weekday and date
 *  otherwise, with the year only when it is another. Days are counted in
 *  `zone`, as `when` counts them. */
export const day = (d: Date, zone: string, now: Date = new Date()): string => dayAt(d, zone, now, undefined);

/** The time of day `d` alone, in `zone` ("16:30"), for a time under a
 *  heading that says its day (`day`). */
export const timeOf = (d: Date, zone: string, locale?: string): string => new Date(d).toLocaleTimeString(locale, { timeStyle: 'short', timeZone: zone });

/** Whether `a` and `b` fall on the same day in `zone`. */
export const sameDay = (a: Date, b: Date, zone: string): boolean => dayIn(new Date(a), zone) === dayIn(new Date(b), zone);

/** `span`, in `locale` (the viewer's when undefined), read at `now`: for the tests. */
export function spanAt(from: Date, to: Date, zone: string, now: Date, locale: string | undefined): string {
    // `when` writes a time today as the time alone; a span says "today", since it reads as a day and its hours.
    const start = `${dayIn(new Date(from), zone) === dayIn(now, zone) ? 'today ' : ''}${whenAt(from, zone, now, locale)}`;
    if (dayIn(new Date(from), zone) !== dayIn(new Date(to), zone)) return `${start} – ${whenAt(to, zone, now, locale)}`;
    return `${start}–${new Date(to).toLocaleTimeString(locale, { timeStyle: 'short', timeZone: zone })}`;
}

/** From one moment to another, as `when` writes the first, with the day said
 *  once: "today 14:00–16:00", "tomorrow 14:00–16:00", "Mon 14:00–16:00";
 *  across midnight, both in full ("Mon 23:00 – Tue 01:00"). For an exam, a
 *  sitting read as one block of time: its day and its hours at a glance,
 *  rather than two dates to compare. Lowercase, for the middle of a
 *  sentence: a line that starts with it capitalises it itself. `spanFull`
 *  says it with whole dates, for a `title`. */
export const span = (from: Date, to: Date, zone: string, now: Date = new Date()): string => spanAt(from, to, zone, now, undefined);

/** `span` with its whole date, for a tooltip: "22 Dec 2026, 14:00–16:00" on
 *  one day, both ends in full across midnight. */
export function spanFull(from: Date, to: Date, zone: string, locale?: string): string {
    if (dayIn(new Date(from), zone) !== dayIn(new Date(to), zone)) return `${whenFull(from, zone, locale)} – ${whenFull(to, zone, locale)}`;
    return `${whenFull(from, zone, locale)}–${new Date(to).toLocaleTimeString(locale, { timeStyle: 'short', timeZone: zone })}`;
}

/** A moment with its whole date, in the viewer's locale (`locale` for the
 *  tests) and in `zone` ("Dec 22, 2026, 16:30"), or a dash for none: what
 *  `when` shortens, for a tooltip that says it in full. */
export const whenFull = (d: Date | null, zone: string, locale?: string): string =>
    d === null ? '—' : new Date(d).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: zone });

/** A size in kilobytes, never below 1. */
export const kb = (n: number): string => `${Math.max(1, Math.round(n / 1024))} KB`;

/** A moment in UTC, with the zone said ("2026-10-07 14:03 UTC"), to the
 *  minute, or to the second when it is not on one ("2026-10-07 14:03:30
 *  UTC"): a sentence that says a project opens at 14:03 must not be read
 *  half a minute early. For sentences the server writes, which reach a
 *  terminal or an IDE wherever its reader is: the Worker has no viewer's
 *  zone to use, and a time without one would be read as local. */
export function utc(d: Date): string {
    const iso = new Date(d).toISOString();
    return `${iso.slice(0, iso.slice(17, 19) === '00' ? 16 : 19).replace('T', ' ')} UTC`;
}
