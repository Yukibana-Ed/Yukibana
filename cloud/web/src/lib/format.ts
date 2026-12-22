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
