/** What the collector is told about an exam, decided without the database
 *  or the network: the roster and times of contract 2 of
 *  docs/exams/design.md, built from what staff read of the exam, and what
 *  the Exam tab says about proctoring. Pure, so it is tested as tables;
 *  #lib/server/proctoring does the I/O around it.
 */

import type { ExamSessionApi } from '@yukibana/telemetry-protocol';

/** How long after the latest participant's close the collector's exam
 *  session ends (open decision 3): a last upload, a last reconnection. */
export const SESSION_END_MARGIN_MS = 10 * 60_000;

/** One participant as the collector's roster needs them. */
export interface RosterEntry {
    /** Their user id: the roster's `id` and their token's `sub`. */
    readonly userId: string;
    /** The name the dashboard shows. */
    readonly name: string;
    /** Their own start, deadline and close (`app.exam_window_for`). */
    readonly start: Date;
    readonly deadline: Date;
    readonly closesAt: Date;
}

/** An exam as staff read it to tell the collector about it. */
export interface ExamSnapshot {
    /** The exam's revision this was read at: what the collector holds once
     *  it accepts what is built from it. */
    readonly revision: number;
    /** The project's title. */
    readonly title: string;
    readonly telemetry: boolean;
    readonly readyAt: Date | null;
    readonly closedAt: Date | null;
    /** The collector's exam session; null until one was stored. */
    readonly sessionRef: string | null;
    /** The project's own start and close: the session's times when the exam has no participant. */
    readonly start: Date;
    readonly closesAt: Date;
    /** Every participant, in a stable order. */
    readonly participants: readonly RosterEntry[];
}

/** The roster: every participant, by user id, with their own deadline and
 *  close in milliseconds (for the dashboard; they decide nothing there). */
export const rosterOf = (participants: readonly RosterEntry[]): ExamSessionApi.Student[] =>
    participants.map(p => ({ id: p.userId, name: p.name, deadline: p.deadline.getTime(), closesAt: p.closesAt.getTime() }));

/** The session's times: from the earliest participant's start to the latest
 *  participant's close plus `SESSION_END_MARGIN_MS`; the exam's own start
 *  and close when it has no participant. Milliseconds. */
export function sessionTimesOf(x: Pick<ExamSnapshot, 'start' | 'closesAt' | 'participants'>): { readonly startTime: number; readonly endTime: number } {
    const starts = x.participants.length === 0 ? [x.start.getTime()] : x.participants.map(p => p.start.getTime());
    const closes = x.participants.length === 0 ? [x.closesAt.getTime()] : x.participants.map(p => p.closesAt.getTime());
    return { startTime: Math.min(...starts), endTime: Math.max(...closes) + SESSION_END_MARGIN_MS };
}

/** The `POST /api/v1/sessions` body for the exam of project `projectId`:
 *  the project's id as the external id (the collector's POST is idempotent
 *  on it), its title, roster and times, and the registry's public key. */
export function createRequestOf(projectId: string, x: ExamSnapshot, publicKey: ExamSessionApi.PublicKey): ExamSessionApi.CreateRequest {
    return { externalId: projectId, title: x.title, students: rosterOf(x.participants), publicKey, ...sessionTimesOf(x) };
}

/** The `PATCH` body that brings the collector in step with `x` at `now`:
 *  for an exam that is not closed, the whole roster, the times and the
 *  title, recomputed, never a part of them; for a closed one, the title and
 *  an end now, so the collector ends a session that has not ended and
 *  builds its archive. The collector answers 409 to anything but a title
 *  after its end, and the caller then sends `titleOnly`. */
export function editRequestOf(x: ExamSnapshot, now: Date): ExamSessionApi.EditRequest {
    if (x.closedAt !== null) return { title: x.title, endTime: now.getTime() };
    return { title: x.title, students: rosterOf(x.participants), ...sessionTimesOf(x) };
}

/** What may still change once an exam session has ended: its title. */
export const titleOnly = (x: Pick<ExamSnapshot, 'title'>): ExamSessionApi.EditRequest => ({ title: x.title });

/** What the collector needs next for `x`: nothing (no telemetry, not ready,
 *  or closed before it ever had a session), a session made, or the one it
 *  has brought in step. */
export function collectorStepOf(x: Pick<ExamSnapshot, 'telemetry' | 'readyAt' | 'closedAt' | 'sessionRef'>): 'none' | 'create' | 'edit' {
    if (!x.telemetry) return 'none';
    if (x.sessionRef !== null) return 'edit';
    return x.readyAt !== null && x.closedAt === null ? 'create' : 'none';
}

/** Where an exam's proctoring stands, as the Exam tab says it:
 *  - `waiting`: telemetry, not ready yet; the session is made when it is marked ready;
 *  - `missing`: ready, but the collector did not make the session (it failed); Retry;
 *  - `behind`: a change has not reached the collector (a call failed); Retry;
 *  - `in-step`: the collector holds the exam as it is;
 *  - null: no proctoring to speak of (no telemetry, or closed without a session). */
export type ProctoringState = 'waiting' | 'missing' | 'behind' | 'in-step';

export function proctoringStateOf(x: {
    readonly telemetry: boolean;
    readonly readyAt: Date | null;
    readonly closedAt: Date | null;
    readonly hasSession: boolean;
    readonly revision: number;
    readonly collectorRevision: number | null;
}): ProctoringState | null {
    if (!x.telemetry) return null;
    if (!x.hasSession) return x.closedAt !== null ? null : x.readyAt === null ? 'waiting' : 'missing';
    return x.collectorRevision !== null && x.collectorRevision >= x.revision ? 'in-step' : 'behind';
}
