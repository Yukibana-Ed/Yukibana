/** What the exam pages say about an exam's times, decided without the
 *  database: its status, a status line, the countdown a student sees, the
 *  dates "Start now" and "Delay by…" make, and the warnings and extra time
 *  as staff type them. Pure, so it is tested as tables, and free of zod, so
 *  a page can import it without shipping the contract's schema to the
 *  browser (#lib/exams holds that side).
 *
 *  Only what a teacher did is stored (`ready_at`, `closed_at`); upcoming,
 *  running and ended follow from the time, here as in the database
 *  (20261217090000_exams.sql), so moving a date moves everything with it.
 */

/** The oldest Yukibana IDE release that knows exams: the banner, the
 *  warnings, submitting by itself at the deadline. An older IDE still
 *  downloads and submits an exam, without any of that (docs/exams/plan.md,
 *  "Transition rules"), which is why the student view says so. The release
 *  after ide-v0.4.0, the last without exams; change it here if exams ship
 *  in another. */
export const EXAM_MIN_IDE_VERSION = '0.5.0';

/** The warnings every exam is given, in minutes before the deadline, until they are the IDE's own setting
 *  (#lib/server/exams `examFormOf`). */
export const DEFAULT_WARNINGS_MIN: readonly number[] = [15, 5, 1];

/** How long after the deadline an exam closes when nobody says: five
 *  minutes, as `app.create_exam` defaults it, for a slow upload. */
export const CLOSE_GRACE_MS = 5 * 60_000;

/** How long before an exam's start staff are warned that it is not ready:
 *  from then on, forgetting is a room of students waiting. */
export const READY_WARNING_MS = 60 * 60_000;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** An exam's status as staff see it, one word each:
 *  - `closed`: staff closed it; nothing runs or changes any more.
 *  - `draft`: not ready, whatever the time (participants see "waiting for
 *    the teacher" from the start on).
 *  - `ready`: ready, before the start.
 *  - `running`: ready, from the start until the last participant's close.
 *  - `ended`: ready, after the last participant's close, not yet closed. */
export type ExamStatus = 'draft' | 'ready' | 'running' | 'ended' | 'closed';

/** What `examStatusOf` reads of an exam. */
export interface ExamClock {
    /** When it was marked ready; null while it is not. */
    readonly readyAt: Date | null;
    /** When staff closed it; null while they have not. */
    readonly closedAt: Date | null;
    /** When it starts for the first participant: the exam's start, moved
     *  by the earliest start shift. */
    readonly start: Date;
    /** When it closes for the last participant: the exam's `closes_at`
     *  moved by the largest start shift plus extra time. Until then
     *  somebody may still be working. */
    readonly lastClosesAt: Date;
}

/** Returns `e`'s status at `now` (see `ExamStatus`). */
export function examStatusOf(e: ExamClock, now: Date): ExamStatus {
    if (e.closedAt !== null) return 'closed';
    if (e.readyAt === null) return 'draft';
    const t = now.getTime();
    if (t < new Date(e.start).getTime()) return 'ready';
    if (t < new Date(e.lastClosesAt).getTime()) return 'running';
    return 'ended';
}

/** A duration in words, coarse enough to read at a glance: "3 days", "2 h
 *  5 min", "12 min", "under a minute". Negative durations are read as
 *  their size. */
export function inWords(ms: number): string {
    const abs = Math.abs(ms);
    if (abs >= 2 * DAY) return `${Math.floor(abs / DAY)} days`;
    if (abs >= HOUR) {
        const h = Math.floor(abs / HOUR);
        const m = Math.floor((abs % HOUR) / MINUTE);
        return m === 0 ? `${h} h` : `${h} h ${m} min`;
    }
    if (abs >= MINUTE) return `${Math.floor(abs / MINUTE)} min`;
    return 'under a minute';
}

/** The Overview's status line for `e` at `now`: "Upcoming · starts in 2 h",
 *  "Not ready · starts in 20 min", "Running · ends in 45 min", "Ended",
 *  "Closed". `deadline` is the exam's own (participants with extra time
 *  end later, which the Participants tab shows). */
export function statusLine(e: ExamClock & { readonly deadline: Date }, now: Date): string {
    const status = examStatusOf(e, now);
    const until = (d: Date) => new Date(d).getTime() - now.getTime();
    switch (status) {
        case 'closed':
            return 'Closed';
        case 'ended':
            return 'Ended · close it to stop all changes';
        case 'running':
            return until(e.deadline) > 0 ? `Running · deadline in ${inWords(until(e.deadline))}` : 'Running · past the deadline, until the last close';
        case 'ready':
            return `Upcoming · starts in ${inWords(until(e.start))}`;
        case 'draft':
            return until(e.start) > 0 ? `Not ready · starts in ${inWords(until(e.start))}` : 'Not ready · participants are waiting for the teacher';
    }
}

/** Returns whether staff should be warned that `e` is not ready: not
 *  closed, not ready, and starting within `READY_WARNING_MS` of `now` or
 *  already started. */
export function needsMarkingReady(e: ExamClock, now: Date): boolean {
    return e.closedAt === null && e.readyAt === null && new Date(e.start).getTime() - now.getTime() < READY_WARNING_MS;
}

/** An exam's three times. */
export interface ExamTimes {
    readonly start: Date;
    readonly deadline: Date;
    readonly closesAt: Date;
}

/** `times`, each moved by `ms` (negative is earlier): what "Delay by…"
 *  saves. The exam's length and its grace after the deadline stay. */
export function shiftedBy(times: ExamTimes, ms: number): ExamTimes {
    const move = (d: Date) => new Date(new Date(d).getTime() + ms);
    return { start: move(times.start), deadline: move(times.deadline), closesAt: move(times.closesAt) };
}

/** `times` moved so that the start is `now`: what "Start now" saves. The
 *  exam keeps its length, so starting early ends early. */
export const startingAt = (times: ExamTimes, now: Date): ExamTimes => shiftedBy(times, now.getTime() - new Date(times.start).getTime());

/** What reading staff's typing gives: the value, or why not, in a sentence. */
export type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string };

/** Reads an extra-time field: whole minutes, 0 or more, as seconds. Empty
 *  is 0. */
export function extraTimeOf(typed: string): Parsed<number> {
    const t = typed.trim();
    if (t === '') return { ok: true, value: 0 };
    if (!/^\d+$/.test(t)) return { ok: false, why: `"${t}" is not a number of minutes.` };
    return { ok: true, value: Number(t) * 60 };
}

/** Reads a start-shift field: whole minutes, negative for earlier, as
 *  seconds. Empty is 0. */
export function shiftOf(typed: string): Parsed<number> {
    const t = typed.trim();
    if (t === '') return { ok: true, value: 0 };
    if (!/^-?\d+$/.test(t)) return { ok: false, why: `"${t}" is not a number of minutes: a start shift is whole minutes, negative for earlier.` };
    return { ok: true, value: Number(t) * 60 };
}

/** A countdown to the second, for a student watching their start come:
 *  "2 days 03:04:05", "1:02:03", "04:05"; "00:00" once it has passed. */
export function countdown(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const pad = (n: number) => String(n).padStart(2, '0');
    const days = Math.floor(total / 86_400);
    const h = Math.floor((total % 86_400) / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (days > 0) return `${days} day${days === 1 ? '' : 's'} ${pad(h)}:${pad(m)}:${pad(s)}`;
    if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
    return `${pad(m)}:${pad(s)}`;
}

/** Where a student stands with one of their exams at `now`:
 *  - `upcoming`: before their start;
 *  - `waiting`: their start has come and staff have not marked it ready
 *    ("Waiting for the teacher");
 *  - `running`: ready, from their start until their own close;
 *  - `over`: past their own close (the list drops it at its next load). */
export type SittingState = 'upcoming' | 'waiting' | 'running' | 'over';

/** Returns `e`'s state for the student whose times these are, at `now`.
 *  The server's `running` is the same rule at the moment it answered; this
 *  follows the clock between loads. */
export function sittingStateOf(e: { readonly ready: boolean; readonly start: Date; readonly closesAt: Date }, now: Date): SittingState {
    const t = now.getTime();
    if (t >= new Date(e.closesAt).getTime()) return 'over';
    if (t < new Date(e.start).getTime()) return 'upcoming';
    return e.ready ? 'running' : 'waiting';
}

/** How long before their start a student sees the countdown to it. */
export const COUNTDOWN_FROM_MS = 60 * 60_000;

/** How loud a student's exam is in their list, from its sitting state:
 *
 *  - `later`: upcoming, more than `COUNTDOWN_FROM_MS` away: one quiet line with
 *    the start, no countdown. A student revising should not face a ticking
 *    card for an exam that is still a day off (decided 2026-12-22).
 *  - `soon`: upcoming within `COUNTDOWN_FROM_MS`: a card with the countdown.
 *  - `waiting`, `running`, `over`: as the sitting state says.
 *
 *  Only `running` opens anything: before it the student cannot see the exam's
 *  project, and its page is a 404. */
export type ExamCard = 'later' | 'soon' | 'waiting' | 'running' | 'over';

/** Returns how loud an exam starting at `start`, in sitting state `state`, is at `now` (`ExamCard`). */
export function examCardOf(state: SittingState, start: Date, now: Date): ExamCard {
    if (state !== 'upcoming') return state;
    return new Date(start).getTime() - now.getTime() > COUNTDOWN_FROM_MS ? 'later' : 'soon';
}
