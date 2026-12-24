/**
 * SPDX-License-Identifier: MIT
 */
import type { ExamSettings } from '@yukibana/config';

/*
 * The pure part of exams in the IDE: the registry's clock as this computer can tell it, where an exam stands, when to
 * warn, and which copy of the settings to keep. Nothing here reads a clock: every time is given, in milliseconds since
 * the epoch, so that it can be tested.
 */

/** A minute in milliseconds. */
export const MINUTE = 60 * 1000;

/**
 * One student's exam settings as the IDE keeps them: the settings and when this computer received them.
 *
 * `offset` is the registry's clock minus this computer's when the settings arrived, so the registry's time now is
 * `Date.now() + offset` (see {@link serverNow}). It is kept with the settings, so a copy read while offline still
 * corrects the clock as it was last known to be wrong.
 */
export interface StoredExam {
    /** The settings, checked against `examSettingsSchema`. */
    readonly settings: ExamSettings;
    /** This computer's clock when they arrived, in ms since the epoch. */
    readonly receivedAt: number;
    /** The registry's clock minus this computer's, in ms; 0 for settings read from a file (see {@link clockOffset}). */
    readonly offset: number;
}

/**
 * Returns how far the registry's clock is ahead of this computer's, in ms (negative when behind), from `serverTime`,
 * the registry's clock in the answer, and `receivedAt`, this computer's clock when the answer arrived.
 *
 * The answer's time in flight is not taken off: it is well under a second, and makes the registry's clock read early,
 * so the IDE warns and submits slightly early rather than late. An unreadable `serverTime` is no correction (0).
 */
export function clockOffset(serverTime: string, receivedAt: number): number {
    const server = Date.parse(serverTime);
    return Number.isNaN(server) ? 0 : server - receivedAt;
}

/** Returns the registry's time when this computer's clock reads `localNow`, given the `offset` of {@link clockOffset}. */
export function serverNow(offset: number, localNow: number): number {
    return localNow + offset;
}

/** An exam's times as instants, in ms since the epoch by the registry's clock. */
export interface ExamTimes {
    /** From when the student can download and work. */
    readonly start: number;
    /** When work becomes late; the IDE warns before it, may submit at it, and locks the editor. */
    readonly deadline: number;
    /** After it the registry refuses submissions. */
    readonly closesAt: number;
}

/** Returns the times of `settings` as instants. */
export function timesOf(settings: ExamSettings): ExamTimes {
    return {
        start: Date.parse(settings.timings.start),
        deadline: Date.parse(settings.timings.deadline),
        closesAt: Date.parse(settings.timings.closesAt),
    };
}

/**
 * Where an exam stands for the student:
 * - `upcoming`: before their start;
 * - `running`: from their start until their deadline;
 * - `over`: from their deadline until their close, while a submission is still taken (late);
 * - `closed`: from their close on.
 */
export type ExamPhase = 'upcoming' | 'running' | 'over' | 'closed';

/** Where an exam stands at one moment, and how long until the next change. */
export interface Countdown {
    /** Where it stands. */
    readonly phase: ExamPhase;
    /**
     * The time left until the next phase, in ms, never negative: until the start when `upcoming`, the deadline when
     * `running`, the close when `over`; 0 when `closed`.
     */
    readonly remaining: number;
}

/**
 * Returns where the exam of `times` stands when this computer's clock reads `localNow`, its clock being `offset` ms
 * behind the registry's (see {@link clockOffset}). Each bound belongs to the phase it starts: at the deadline exactly,
 * the exam is `over`.
 */
export function countdown(times: ExamTimes, offset: number, localNow: number): Countdown {
    const now = serverNow(offset, localNow);
    if (now < times.start) {
        return { phase: 'upcoming', remaining: times.start - now };
    }
    if (now < times.deadline) {
        return { phase: 'running', remaining: times.deadline - now };
    }
    if (now < times.closesAt) {
        return { phase: 'over', remaining: times.closesAt - now };
    }
    return { phase: 'closed', remaining: 0 };
}

/**
 * Returns `ms` as a countdown, `h:mm:ss`, or `m:ss` under an hour, rounded up to the second so that it reads `0:00`
 * only once the time is up. Negative is read as 0.
 */
export function formatRemaining(ms: number): string {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const ss = String(seconds).padStart(2, '0');
    return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${ss}` : `${minutes}:${ss}`;
}

/** The warnings the IDE gives before the deadline when the person has not changed the setting: 15, 5 and 1 minutes. */
export const DEFAULT_WARNINGS: readonly number[] = [15, 5, 1];

/**
 * Returns the warnings the person's setting `value` asks for, in minutes before the deadline, largest first, each once.
 *
 * The setting is the person's own and may hold anything: each entry is a number or a string of one, and what is not a
 * positive finite number is dropped; an empty result means no warnings. A value that is not a list at all is read as the default.
 */
export function warningSchedule(value: unknown): number[] {
    if (!Array.isArray(value)) {
        return [...DEFAULT_WARNINGS];
    }
    const minutes = value.map(minutesOf).filter((m): m is number => m !== undefined && Number.isFinite(m) && m > 0);
    return [...new Set(minutes)].sort((a, b) => b - a);
}

/**
 * Returns the minutes one entry of the warnings setting says, or `undefined`. The Settings editor keeps the entries as
 * strings, since it edits no other kind of list; settings.json written by hand may hold numbers.
 */
function minutesOf(entry: unknown): number | undefined {
    if (typeof entry === 'number') {
        return entry;
    }
    if (typeof entry === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(entry)) {
        return Number(entry);
    }
    return undefined;
}

/**
 * Returns the warning to give now, in minutes before the deadline, or `undefined` for none.
 *
 * `schedule` is {@link warningSchedule}'s; `remaining` the time left until the deadline, in ms; `given` the warnings
 * given already for this deadline. A warning is due once the time left is at most its minutes. When several are (the
 * IDE was closed, or the settings arrived late), only the nearest is given: an IDE opened 3 minutes before the deadline
 * says "5 minutes left", not "15" then "5". The caller marks every warning at or above it given ({@link givenUpTo}).
 * Past the deadline (`remaining <= 0`) none is due.
 */
export function dueWarning(schedule: readonly number[], remaining: number, given: ReadonlySet<number>): number | undefined {
    if (remaining <= 0) {
        return undefined;
    }
    const due = schedule.filter(m => remaining <= m * MINUTE);
    if (due.length === 0) {
        return undefined;
    }
    const nearest = Math.min(...due);
    return given.has(nearest) ? undefined : nearest;
}

/** Returns the warnings of `schedule` that count as given once the warning of `minutes` is: it and every larger one. */
export function givenUpTo(schedule: readonly number[], minutes: number): number[] {
    return schedule.filter(m => m >= minutes);
}

/**
 * What asking for the settings of an exam gave:
 * - `found`: settings, as the registry (or the development file) answered;
 * - `none`: the registry says there are none for this person (no exam, not a participant, or removed);
 * - `unknown`: no answer that says anything (offline, logged out, a registry error, settings that do not parse).
 */
export type ExamFetch = { readonly kind: 'found'; readonly exam: StoredExam } | { readonly kind: 'none' } | { readonly kind: 'unknown'; readonly reason: string };

/**
 * Returns the copy to keep after a fetch, given the copy `stored`, if any, and what the fetch gave. `undefined`: keep
 * none (forget the stored one).
 *
 * - New settings replace the stored ones, unless the stored ones have a higher revision (an answer that overtook a
 *   newer one): a revision never decreases. The same revision is taken, for its fresher `serverTime`.
 * - `none` forgets them: that is how a student removed from an exam, or an exam deleted, reaches the IDE.
 * - `unknown` keeps the last good copy: offline, the exam goes on with what was known.
 */
export function nextStored(stored: StoredExam | undefined, fetched: ExamFetch): StoredExam | undefined {
    switch (fetched.kind) {
        case 'found':
            return stored !== undefined && stored.settings.revision > fetched.exam.settings.revision ? stored : fetched.exam;
        case 'none':
            return undefined;
        case 'unknown':
            return stored;
    }
}

/** How long the IDE waits after a fetch that gave nothing before trying again, at most: a minute. */
export const RETRY_AFTER_FAILURE = MINUTE;

/** How long the IDE waits before asking about a project that has no exam again: half an hour. */
export const RECHECK_WITHOUT_EXAM = 30 * MINUTE;

/**
 * Returns how long to wait, in ms, before fetching the settings again, given the copy kept after a fetch and whether
 * that fetch failed (`unknown`).
 *
 * With settings, every `refreshAfterSec`, as the registry asks; after a failure, sooner when that is shorter
 * ({@link RETRY_AFTER_FAILURE}), so a laptop back online learns of an extension quickly. Without settings, every
 * {@link RECHECK_WITHOUT_EXAM}, or a minute after a failure: a project becomes an exam rarely, and the registry
 * answers 404 until a day before the start.
 */
export function refreshDelay(kept: StoredExam | undefined, failed: boolean): number {
    const regular = kept === undefined ? RECHECK_WITHOUT_EXAM : kept.settings.refreshAfterSec * 1000;
    return failed ? Math.min(regular, RETRY_AFTER_FAILURE) : regular;
}

/** How long an automatic submission waits before trying again, after the n-th failure (from 1): 5 s, doubling, at most a minute. */
export function retryDelay(failures: number): number {
    return Math.min(5000 * 2 ** Math.max(0, failures - 1), MINUTE);
}

/**
 * The connection to the telemetry server (the collector) of an exam with telemetry, as the exam banner shows it:
 * - `connecting`: the first connection is being made;
 * - `connected`: the collector welcomed the IDE, and receives its journal;
 * - `reconnecting`: the connection was lost or could not be made, and the IDE tries again (the exam goes on meanwhile);
 * - `ended`: the collector closed the exam session (its end): final;
 * - `refused`: the collector refused the token, and a fresh copy of the settings brought no other one: stopped;
 * - `superseded`: another window or computer took over this student session: stopped.
 */
export type ProctoringStatus = 'connecting' | 'connected' | 'reconnecting' | 'ended' | 'refused' | 'superseded';
