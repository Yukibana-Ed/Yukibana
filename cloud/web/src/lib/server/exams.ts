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
import { shiftedBy, startingAt, warningsOf } from '#lib/exam-times.ts';
import type { SubmissionRow } from '#lib/hand-ins.ts';
import { instantOf, isZone, type Reading } from '#lib/wall-time.ts';
import { text } from './form';
import { trustId, type EditionId, type ExamId, type ProjectId, type ReleaseId, type UserId } from '#lib/ids.ts';
import { asUser, type Tx } from './db';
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
    return asUser(ctx.sql, claims, myExamRows);
}

/** `myExams` inside a transaction the caller already holds, for a page
 *  whose load reads more than the exams. */
export async function myExamRows(tx: Tx): Promise<ExamJson[]> {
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

/** One exam of a project as staff see it, on the project's Exams tab and
 *  at the head of the exam's own page. Field names are the database's. */
export interface StaffExam {
    readonly exam_id: ExamId;
    readonly title: string;
    /** When participants may start, once it is armed. */
    readonly start: Date;
    /** The exam's own deadline; each participant's is this plus their extra time. */
    readonly deadline: Date;
    /** The exam's own close; each participant's is this plus their extra time. */
    readonly closes_at: Date;
    /** When it was armed (its release pinned); null while it is not. */
    readonly armed_at: Date | null;
    /** When staff closed it; null while they have not. */
    readonly closed_at: Date | null;
    /** Whether the IDE submits by itself at each participant's deadline. */
    readonly auto_submit: boolean;
    /** Seconds before the deadline at which the IDE warns, as stored. */
    readonly warn_before: readonly number[];
    /** Whether it has live telemetry; always false until phase 3. */
    readonly telemetry: boolean;
    /** The release pinned by arming, and its label ('' for none); null while not armed. */
    readonly release_id: ReleaseId | null;
    readonly release_label: string | null;
    /** How many participants it has. */
    readonly participants: number;
    /** `closes_at` plus the largest extra time among its participants:
     *  until then, somebody may still be working. */
    readonly last_closes_at: Date;
}

const STAFF_EXAM_COLUMNS = (tx: Tx) => tx`
    x.exam_id, x.title, x.start, x.deadline, x.closes_at, x.armed_at, x.closed_at, x.auto_submit,
    to_json(x.warn_before) as warn_before, x.telemetry, x.release_id, r.label as release_label,
    (select count(*)::int from exam_participant ep where ep.exam_id = x.exam_id) as participants,
    x.closes_at + coalesce((select max(ep.extra_time) from exam_participant ep where ep.exam_id = x.exam_id), interval '0') as last_closes_at`;

/** Every exam of `project` the caller may read, newest start first: all of
 *  them for staff of its edition, none for anybody else (the `exam`
 *  policy decides, not this). */
export async function projectExams(tx: Tx, project: ProjectId): Promise<StaffExam[]> {
    return tx<StaffExam[]>`
    select ${STAFF_EXAM_COLUMNS(tx)}
    from exam x left join project_release r on r.release_id = x.release_id
    where x.project_id = ${project}
    order by x.start desc, x.exam_id`;
}

/** Exam `exam` of `project` as `projectExams` lists it, or null when the
 *  caller cannot read it, it is another project's, or there is no such exam. */
export async function staffExam(tx: Tx, project: ProjectId, exam: ExamId): Promise<StaffExam | null> {
    const [row] = await tx<StaffExam[]>`
    select ${STAFF_EXAM_COLUMNS(tx)}
    from exam x left join project_release r on r.release_id = x.release_id
    where x.project_id = ${project} and x.exam_id = ${exam}`;
    return row ?? null;
}

/** One student of the edition on an exam's Participants tab. */
export interface ExamStudent {
    /** The enrolment's address, lowercase: the row's key. */
    readonly email: string;
    /** Their account; null until they first log in, and then they cannot be a participant yet. */
    readonly user_id: UserId | null;
    readonly full_name: string | null;
    readonly github_login: string | null;
    /** Whether they sit this exam. */
    readonly included: boolean;
    /** Their extra time, in whole seconds; 0 when they are not a participant. */
    readonly extra_sec: number;
    /** Their own deadline and close (the exam's plus their extra time), as
     *  `app.exam_window_for` gives them; null when they are not a participant. */
    readonly own_deadline: Date | null;
    readonly own_closes_at: Date | null;
}

/** Every student of `edition`, by address, with where they stand in `exam`. */
export async function examStudents(tx: Tx, edition: EditionId, exam: ExamId): Promise<ExamStudent[]> {
    return tx<ExamStudent[]>`
    select en.email, en.user_id, u.full_name, u.github_login, ep.user_id is not null as included,
           coalesce(extract(epoch from ep.extra_time), 0)::int as extra_sec, w.deadline as own_deadline, w.closes_at as own_closes_at
    from enrollment en
    left join app_user u on u.user_id = en.user_id
    left join exam_participant ep on ep.exam_id = ${exam} and ep.user_id = en.user_id
    left join lateral app.exam_window_for(${exam}, en.user_id) w on ep.user_id is not null
    where en.edition_id = ${edition} and en.role = 'student'
    order by en.email`;
}

/** Every submission made in `exam`, newest first, each `late` against its
 *  author's own deadline (`app.exam_window_for`: the exam's plus their
 *  extra time). Somebody no longer a participant has no window left to
 *  compare with, and their submissions are not called late. */
export async function examSubmissions(tx: Tx, exam: ExamId): Promise<SubmissionRow[]> {
    return tx<SubmissionRow[]>`
    select s.submission_id, s.submitted_at, s.byte_size, encode(s.sha256, 'hex') as sha256, s.author_id, u.full_name, u.github_login,
           coalesce(s.submitted_at > w.deadline, false) as late, s.base_release_id as base_id, s.trigger::text as trigger
    from submission s
    left join app_user u on u.user_id = s.author_id
    left join lateral app.exam_window_for(s.exam_id, s.author_id) w on true
    where s.exam_id = ${exam}
    order by s.submitted_at desc`;
}

/** What reading an exam form gives: the input, or why not, in a sentence. */
export type ExamForm = { readonly ok: true; readonly input: ExamInput } | { readonly ok: false; readonly why: string };

/** Reads the New exam and Settings forms: `title`; `start`, `deadline` and
 *  `closes_at` as wall times in the form's `zone`, each keeping the
 *  instant in its `…_was` field when its text is unchanged (#lib/wall-time);
 *  `auto_submit` (a checkbox: present is on); `warnings` (minutes, as
 *  `warningsOf` reads them); and `telemetry` (`true` or not, a hidden field
 *  that carries the exam's own value, since no page offers it yet). An empty
 *  close is the deadline plus five minutes. */
export function examFormOf(form: FormData): ExamForm {
    const title = text(form, 'title');
    if (title === '') return { ok: false, why: 'An exam needs a title.' };
    const zone = text(form, 'zone');
    if (!isZone(zone)) return { ok: false, why: 'This page is out of date: reload it and save again.' };
    const read = (name: string): Reading => {
        const was = new Date(text(form, `${name}_was`));
        return instantOf(text(form, name), zone, Number.isNaN(was.getTime()) ? null : was);
    };
    const start = read('start');
    if (!start.ok) return start;
    if (start.at === null) return { ok: false, why: 'An exam needs a start.' };
    const deadline = read('deadline');
    if (!deadline.ok) return deadline;
    if (deadline.at === null) return { ok: false, why: 'An exam needs a deadline.' };
    const closesAt = read('closes_at');
    if (!closesAt.ok) return closesAt;
    if (deadline.at <= start.at) return { ok: false, why: 'The deadline must come after the start.' };
    if (closesAt.at !== null && closesAt.at < deadline.at) return { ok: false, why: 'The exam cannot close before its deadline.' };
    const warnings = warningsOf(text(form, 'warnings'));
    if (!warnings.ok) return warnings;
    return {
        ok: true,
        input: {
            title,
            start: start.at,
            deadline: deadline.at,
            closesAt: closesAt.at,
            telemetry: text(form, 'telemetry') === 'true',
            autoSubmit: form.get('auto_submit') !== null,
            warnBeforeSec: warnings.value,
        },
    };
}

/** How "Start now" and "Delay by…" move an exam. */
export type Shift = { readonly kind: 'now' } | { readonly kind: 'delay'; readonly ms: number };

/** Moves `exam`'s three times as `shift` says, keeping its title and
 *  settings, through `app.edit_exam`, in one transaction with reading them.
 *  The read takes no lock: `authenticated` may not `select … for update` a
 *  table it cannot update (that was a 403 for every delay), and
 *  `app.edit_exam` locks the project itself, so two shifts take turns at
 *  the write. Throws a 404 when the caller cannot read the exam, else the
 *  database's refusal as `editExam` does. */
export async function shiftExam(ctx: Context, claims: Claims, exam: ExamId, shift: Shift): Promise<void> {
    await asUser(ctx.sql, claims, async tx => {
        const [x] = await tx<
            { title: string; start: Date; deadline: Date; closes_at: Date; telemetry: boolean; auto_submit: boolean; warn: string; now: Date }[]
        >`select title, start, deadline, closes_at, telemetry, auto_submit, array_to_string(warn_before, ',') as warn, now() as now
          from exam where exam_id = ${exam}`;
        if (x === undefined) error(404, 'No such exam.');
        const was = { start: x.start, deadline: x.deadline, closesAt: x.closes_at };
        const to = shift.kind === 'now' ? startingAt(was, x.now) : shiftedBy(was, shift.ms);
        await tx`
      select app.edit_exam(${exam}, ${x.title}, ${to.start}, ${to.deadline}, ${to.closesAt}::timestamptz,
                           ${x.telemetry}, ${x.auto_submit}, string_to_array(${x.warn}::text, ',')::bigint[])`;
    });
}
