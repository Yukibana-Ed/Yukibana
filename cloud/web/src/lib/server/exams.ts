/** Exams, as the caller: the reads behind `GET /api/exams` and
 *  `GET /api/exams/:id/settings`, and staff's writes, each one transaction
 *  under `asUser` through the functions of the exams migration
 *  (cloud/db/supabase/migrations/20261217090000_exams.sql). Those functions
 *  decide who may do what and audit; nothing is decided or filtered here.
 *  A write the database refuses throws its error as it is (42501 for a
 *  caller who may not, 23514 for a state that does not allow it): a route
 *  maps it with `answering` or `refusalOf`.
 */

import { error } from '@sveltejs/kit';
import type { ExamSettings } from '@yukibana/config/exam';
import type { ExamJson } from '#lib/api.ts';
import type { Claims } from '#lib/claims.ts';
import { examSettingsOf, type ExamSettingsRow } from '#lib/exams.ts';
import { trustId, type ExamId, type ProjectId, type ReleaseId, type UserId } from '#lib/ids.ts';
import { asUser } from './db';
import type { Context } from './context';

/** Answers 404 unless exams are on (`EXAMS_ENABLED`), the same 404 as an
 *  exam that does not exist, so a registry with exams off looks like one
 *  from before them. Every exam route calls it first. */
export function requireExams(ctx: Context): void {
    if (!ctx.config.examsEnabled) error(404, 'Not found');
}

/** Returns the caller's upcoming and running exams, as `app.my_exams`
 *  lists them: ordered by their own start, times their own. Empty, not an
 *  error, for staff and for anyone with none. */
export async function myExams(ctx: Context, claims: Claims): Promise<ExamJson[]> {
    return asUser(ctx.sql, claims, async tx => {
        const rows = await tx<
            {
                exam_id: string;
                edition_id: string;
                project_id: string;
                project_slug: string;
                title: string;
                start: Date;
                deadline: Date;
                closes_at: Date;
                armed: boolean;
                running: boolean;
            }[]
        >`select exam_id, edition_id, project_id, project_slug, title, start, deadline, closes_at, armed, running from app.my_exams()`;
        return rows.map(r => ({
            examId: r.exam_id,
            editionId: r.edition_id,
            projectId: r.project_id,
            projectSlug: r.project_slug,
            title: r.title,
            start: r.start.toISOString(),
            deadline: r.deadline.toISOString(),
            closesAt: r.closes_at.toISOString(),
            armed: r.armed,
            running: r.running,
        }));
    });
}

/** Returns the caller's exam settings for `exam` (design, contract 1), as
 *  `app.exam_settings_for` gives them and `examSettingsOf` checks them:
 *  their own times, extra time included, the registry's clock, and their
 *  own revision. `telemetry` is null until the registry signs tokens.
 *
 *  Throws a 404 when the database gives no row, whichever the reason: not
 *  a participant, not a student of the edition, a project archived, more
 *  than a day before their start, or no such exam. Throws
 *  `InvalidExamSettings` when the row breaks the contract (a server bug). */
export async function examSettings(ctx: Context, claims: Claims, exam: ExamId): Promise<ExamSettings> {
    const row = await asUser(ctx.sql, claims, async tx => {
        const [r] = await tx<ExamSettingsRow[]>`
      select exam_id, project_id, title, revision::text as revision, server_time, refresh_after_sec,
             start, deadline, closes_at, auto_submit, to_json(warn_before) as warn_before, telemetry, websocket_url, armed
      from app.exam_settings_for(${exam})`;
        return r ?? null;
    });
    if (row === null) error(404, 'No such exam.');
    return examSettingsOf(row);
}

/** What staff give an exam when they create or edit it. The warnings travel
 *  as comma-separated text and become a `bigint[]` in SQL: the client
 *  connects without fetching the database's types, so it cannot say what an
 *  array is (and a JSON text it sends as a JSON string). */
export interface ExamInput {
    /** For people; not empty (the table refuses blank). */
    readonly title: string;
    /** When participants may start. */
    readonly start: Date;
    /** When work is due, after `start`. */
    readonly deadline: Date;
    /** When submissions stop, not before `deadline`; null for the deadline plus five minutes. */
    readonly closesAt: Date | null;
    /** Whether the exam has live telemetry; fixed once armed. */
    readonly telemetry: boolean;
    /** Whether the IDE submits by itself at each student's deadline. */
    readonly autoSubmit: boolean;
    /** Seconds before the deadline at which the IDE warns, each positive. */
    readonly warnBeforeSec: readonly number[];
}

/** Creates an exam of `project` with `input`, every student of the edition
 *  with an account a participant (but those already in an overlapping exam
 *  of the project), as `app.create_exam` does, and returns its id. Throws
 *  the database's refusal: 42501 for a caller who is not staff (or a
 *  project that does not exist), 23514 for an archived project or dates out
 *  of order. */
export async function createExam(ctx: Context, claims: Claims, project: ProjectId, input: ExamInput): Promise<ExamId> {
    return asUser(ctx.sql, claims, async tx => {
        const [r] = await tx<{ id: string }[]>`
      select app.create_exam(${project}, ${input.title}, ${input.start}, ${input.deadline}, ${input.closesAt}::timestamptz,
                             ${input.telemetry}, ${input.autoSubmit}, string_to_array(${input.warnBeforeSec.join(',')}::text, ',')::bigint[]) as id`;
        if (r === undefined) throw new Error('app.create_exam returned no row');
        return trustId<ExamId>(r.id);
    });
}

/** Replaces `exam`'s title, dates and settings with `input`, as
 *  `app.edit_exam` does; also while it runs, which is how a delay or an
 *  extension is made. Every participant's revision moves, so their IDE
 *  sees the change at its next poll. Throws the database's refusal: 42501,
 *  or 23514 for a closed exam, a telemetry switch changed after arming, or
 *  a participant left in two overlapping exams. */
export async function editExam(ctx: Context, claims: Claims, exam: ExamId, input: ExamInput): Promise<void> {
    await asUser(
        ctx.sql,
        claims,
        tx => tx`
      select app.edit_exam(${exam}, ${input.title}, ${input.start}, ${input.deadline}, ${input.closesAt}::timestamptz,
                           ${input.telemetry}, ${input.autoSubmit}, string_to_array(${input.warnBeforeSec.join(',')}::text, ',')::bigint[])`,
    );
}

/** Makes `participant` a participant of `exam` with `extraTimeSec` seconds of
 *  extra time (0 for none), or changes their extra time, as
 *  `app.set_participant` does. Throws the database's refusal: 42501, or
 *  23514 for a closed exam, someone who is not a student of the edition, a
 *  negative extra time, or an overlap. */
export async function setParticipant(ctx: Context, claims: Claims, exam: ExamId, participant: UserId, extraTimeSec: number): Promise<void> {
    await asUser(ctx.sql, claims, tx => tx`select app.set_participant(${exam}, ${participant}, make_interval(secs => ${extraTimeSec}))`);
}

/** Removes `participant` from `exam`, as `app.remove_participant` does: they
 *  stop downloading and submitting as of now, and their submissions keep
 *  the exam's id. Removing somebody who is not one changes nothing. Throws
 *  the database's refusal: 42501, or 23514 for a closed exam. */
export async function removeParticipant(ctx: Context, claims: Claims, exam: ExamId, participant: UserId): Promise<void> {
    await asUser(ctx.sql, claims, tx => tx`select app.remove_participant(${exam}, ${participant})`);
}

/** Arms `exam`: pins the project's newest release, which participants
 *  download from their start on, and returns it. Idempotent, as
 *  `app.arm_exam` is: an armed exam answers the release it pinned. Throws
 *  the database's refusal: 42501, or 23514 for a closed exam, an archived
 *  project, or a project without a release. */
export async function armExam(ctx: Context, claims: Claims, exam: ExamId): Promise<ReleaseId> {
    return asUser(ctx.sql, claims, async tx => {
        const [r] = await tx<{ id: string }[]>`select app.arm_exam(${exam}) as id`;
        if (r === undefined) throw new Error('app.arm_exam returned no row');
        return trustId<ReleaseId>(r.id);
    });
}

/** Closes `exam`: from now on it runs for nobody and can no longer change.
 *  Closing a closed exam changes nothing. Throws 42501 for a caller who
 *  may not. */
export async function closeExam(ctx: Context, claims: Claims, exam: ExamId): Promise<void> {
    await asUser(ctx.sql, claims, tx => tx`select app.close_exam(${exam})`);
}

/** Deletes `exam`, which was never armed. Throws 42501, or 23514 for an
 *  armed exam, which is closed instead. */
export async function deleteExam(ctx: Context, claims: Claims, exam: ExamId): Promise<void> {
    await asUser(ctx.sql, claims, tx => tx`select app.delete_exam(${exam})`);
}
