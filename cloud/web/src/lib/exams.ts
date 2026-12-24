/** What an exam means on the wire, decided without the database: the
 *  submission trigger a request asks for, and the exam settings an IDE
 *  receives (contract 1 of docs/exams/design.md), built from what
 *  `app.exam_settings_for` returned. Pure, so both are tested as tables;
 *  #lib/server/exams does the I/O around them.
 */

import { EXAM_SETTINGS_VERSION, examSettingsSchema, type ExamSettings } from '@yukibana/config/exam';

/** Why a submission was sent, as `app.submission_trigger` spells it: `auto`
 *  when the IDE submitted by itself at the deadline, `manual` for everything
 *  else. The client's word, recorded and shown, and never a permission. */
export type SubmissionTrigger = 'manual' | 'auto';

/** Returns the trigger a submission's `?trigger=` asks for: `auto` for
 *  exactly `auto`, `manual` for anything else, absent included. Never
 *  refuses: an older IDE sends nothing, a newer one might send a word this
 *  registry does not know, and neither may cost a student their hand-in. */
export const triggerOf = (value: string | null): SubmissionTrigger => (value === 'auto' ? 'auto' : 'manual');

/** One row of `app.exam_settings_for`, as the query in #lib/server/exams
 *  selects it (the revision as text). */
export interface ExamSettingsRow {
    readonly project_id: string;
    readonly title: string;
    /** A bigint, as text, so that postgres.js need not guess. */
    readonly revision: string;
    readonly server_time: Date;
    readonly refresh_after_sec: number;
    readonly start: Date;
    readonly deadline: Date;
    readonly closes_at: Date;
    readonly telemetry: boolean;
    /** The collector's student endpoint; null without telemetry, before the
     *  exam is ready, or before the collector made its session. */
    readonly websocket_url: string | null;
    readonly ready: boolean;
    /** The collector's exam session, which the participant's token names as
     *  its `aud`; null exactly when `websocket_url` is. */
    readonly session_ref: string | null;
}

/** The ways `examSettingsOf` can fail: the database answered something the
 *  contract cannot carry. A bug on the registry's side, never the
 *  caller's: a route answers it with a 500 and reports it. */
export class InvalidExamSettings extends Error {}

/** Returns the exam settings `row` describes, checked against
 *  `examSettingsSchema` (the contract the IDE parses with), so a registry
 *  bug is a 500 here rather than settings an IDE refuses.
 *
 *  Every time is written as `Date.toISOString` writes it, in UTC with a
 *  `Z`, as the contract requires. `telemetry` is what the caller gives,
 *  whatever the row says: the token is the registry's to sign
 *  (#lib/server/exams `examSettings` signs it), and without one there is no
 *  telemetry to give, so it defaults to null.
 *
 *  - Throws `InvalidExamSettings` naming every field that fails the schema,
 *    such as a revision past `Number.MAX_SAFE_INTEGER`. */
export function examSettingsOf(row: ExamSettingsRow, telemetry: ExamSettings['telemetry'] = null): ExamSettings {
    const revision = Number(row.revision);
    const parsed = examSettingsSchema.safeParse({
        version: EXAM_SETTINGS_VERSION,
        projectId: row.project_id,
        title: row.title,
        revision: Number.isSafeInteger(revision) ? revision : Number.NaN,
        serverTime: row.server_time.toISOString(),
        refreshAfterSec: row.refresh_after_sec,
        timings: { start: row.start.toISOString(), deadline: row.deadline.toISOString(), closesAt: row.closes_at.toISOString() },
        telemetry,
    } satisfies ExamSettings);
    if (parsed.success) return parsed.data;
    const fields = parsed.error.issues.map(i => `${i.path.map(String).join('.')}: ${i.message}`).join('; ');
    throw new InvalidExamSettings(`the exam settings of project ${row.project_id} break the contract (${fields})`);
}
