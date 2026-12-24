/** Exams, as the caller: the reads behind `GET /api/exams` and
 *  `GET /api/projects/:id/exam/settings`, and staff's writes, each one transaction
 *  under `asUser` through the functions of the exams migration
 *  (cloud/db/supabase/migrations/20261217090000_exams.sql). Those functions
 *  decide who may do what and audit; nothing is decided or filtered here.
 *  A write the database refuses throws its error as it is (42501 for a
 *  caller who may not, 23514 for a state that does not allow it): a route
 *  maps it with `answering` or `refusalOf`.
 *
 *  A project has at most one exam, and the exam is an extension of its
 *  project: it is found by the project's id everywhere, its title is the
 *  project's, and its start, deadline and close are the project's
 *  `available_after`, `deadline` and `closes_at`.
 */

import { error } from '@sveltejs/kit';
import type { ExamSettings } from '@yukibana/config/exam';
import type { ExamJson } from '#lib/api.ts';
import type { Claims } from '#lib/claims.ts';
import { examSettingsOf, type ExamSettingsRow } from '#lib/exams.ts';
import { shiftedBy, startingAt } from '#lib/exam-times.ts';
import { instantOf, isZone, type Reading } from '#lib/wall-time.ts';
import { text } from './form';
import { trustId, type EditionId, type ProjectId, type ReleaseId, type UserId } from '#lib/ids.ts';
import { asUser, type Tx } from './db';
import { studentTelemetry } from './proctoring';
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
            project_id: string;
            edition_id: string;
            project_slug: string;
            title: string;
            course_code: string;
            course_title: string;
            edition_label: string;
            start: Date;
            deadline: Date;
            closes_at: Date;
            ready: boolean;
            running: boolean;
        }[]
    >`
    select m.project_id, m.edition_id, m.project_slug, m.title, c.code as course_code, e.title as course_title, e.label as edition_label,
           m.start, m.deadline, m.closes_at, m.ready, m.running
    from app.my_exams() m
    join course_edition e on e.edition_id = m.edition_id
    join course c on c.course_id = e.course_id
    order by m.start, m.project_id`;
    return rows.map(r => ({
        projectId: r.project_id,
        editionId: r.edition_id,
        projectSlug: r.project_slug,
        title: r.title,
        courseCode: r.course_code,
        courseTitle: r.course_title,
        editionLabel: r.edition_label,
        start: r.start.toISOString(),
        deadline: r.deadline.toISOString(),
        closesAt: r.closes_at.toISOString(),
        ready: r.ready,
        running: r.running,
    }));
}

/** Returns the caller's settings for the exam of `project` (design,
 *  contract 1), as `app.exam_settings_for` gives them and `examSettingsOf`
 *  checks them: their own times, extra time and start shift included, the
 *  registry's clock, and their own revision. `telemetry` carries the
 *  collector's student endpoint and a fresh token for the caller, signed
 *  with `iss` `issuer` (the registry's canonical origin), when the exam has
 *  telemetry, is ready and has its exam session, and proctoring is
 *  configured (#lib/server/proctoring `studentTelemetry`); null otherwise.
 *
 *  Throws a 404 when the database gives no row, whichever the reason: the
 *  project is no exam, the caller is not a participant or not a student of
 *  the edition, the project is archived, more than a day before their
 *  start, or no such project. Throws `InvalidExamSettings` when the row
 *  breaks the contract (a server bug). */
export async function examSettings(ctx: Context, claims: Claims, project: ProjectId, issuer: string): Promise<ExamSettings> {
    const row = await asUser(ctx.sql, claims, async tx => {
        const [r] = await tx<ExamSettingsRow[]>`
      select project_id, title, revision::text as revision, server_time, refresh_after_sec,
             start, deadline, closes_at, telemetry, websocket_url, ready, session_ref
      from app.exam_settings_for(${project})`;
        return r ?? null;
    });
    if (row === null) error(404, 'No such exam.');
    return examSettingsOf(row, await studentTelemetry(ctx, claims, row, issuer));
}

/** What staff give an exam when they make a project one or edit it. The
 *  dates are the project's window; the title is the project's, and changes
 *  with it. The warnings travel as comma-separated text and become a
 *  `bigint[]` in SQL: the client connects without fetching the database's
 *  types, so it cannot say what an array is (and a JSON text it sends as a
 *  JSON string). */
export interface ExamInput {
    /** When participants may start: the project's `available_after`. */
    readonly start: Date;
    /** When work is due, after `start`: the project's `deadline`. */
    readonly deadline: Date;
    /** When submissions stop, not before `deadline`: the project's
     *  `closes_at`; null for the deadline plus five minutes. */
    readonly closesAt: Date | null;
    /** Whether the exam has live telemetry; fixed once ready. */
    readonly telemetry: boolean;
}

/** `createExam` inside a transaction the caller already holds, for New
 *  project's "This is an exam", which makes the project and its exam in one. */
export async function createExamIn(tx: Tx, project: ProjectId, input: ExamInput): Promise<void> {
    await tx`
      select app.create_exam(${project}, ${input.start}, ${input.deadline}, ${input.closesAt}::timestamptz, ${input.telemetry})`;
}

/** Makes `project` an exam with `input`, as `app.create_exam` does: its
 *  window becomes the exam's dates, and every student of the edition with
 *  an account a participant. From then on its students see it only
 *  through the exam. Throws the database's refusal: 42501 for a caller who
 *  is not staff (or a project that does not exist), 23514 for an archived
 *  project, one that is already an exam, or dates out of order. */
export async function createExam(ctx: Context, claims: Claims, project: ProjectId, input: ExamInput): Promise<void> {
    await asUser(ctx.sql, claims, tx => createExamIn(tx, project, input));
}

/** Replaces the exam's dates (the project's window) and settings with
 *  `input`, as `app.edit_exam` does; also while it runs, which is how a
 *  delay or an extension is made. Every participant's revision moves, so
 *  their IDE sees the change at its next poll. Throws the database's
 *  refusal: 42501 (also for a project that is no exam), or 23514 for a
 *  closed exam, a telemetry switch changed after it was marked ready, or dates out of
 *  order. */
export async function editExam(ctx: Context, claims: Claims, project: ProjectId, input: ExamInput): Promise<void> {
    await asUser(
        ctx.sql,
        claims,
        tx => tx`
      select app.edit_exam(${project}, ${input.start}, ${input.deadline}, ${input.closesAt}::timestamptz, ${input.telemetry})`,
    );
}

/** Makes `participant` a participant of the exam of `project` with
 *  `extraSec` seconds of extra time and their window moved by `shiftSec`
 *  seconds (negative is earlier; 0 for neither), or changes those, as
 *  `app.set_participant` does. Throws the database's refusal: 42501, or
 *  23514 for a closed exam, someone who is not a student of the edition,
 *  or a negative extra time. */
export async function setParticipant(ctx: Context, claims: Claims, project: ProjectId, participant: UserId, extraSec: number, shiftSec: number): Promise<void> {
    await asUser(ctx.sql, claims, tx => tx`select app.set_participant(${project}, ${participant}, make_interval(secs => ${extraSec}), make_interval(secs => ${shiftSec}))`);
}

/** Removes `participant` from the exam of `project`, as
 *  `app.remove_participant` does: they stop seeing, downloading and
 *  submitting as of now; their submissions stay. Removing somebody who is
 *  not one changes nothing. Throws the database's refusal: 42501, or 23514
 *  for a closed exam. */
export async function removeParticipant(ctx: Context, claims: Claims, project: ProjectId, participant: UserId): Promise<void> {
    await asUser(ctx.sql, claims, tx => tx`select app.remove_participant(${project}, ${participant})`);
}

/** Marks the exam of `project` ready: pins the project's newest release, which
 *  participants download from their start on, and returns it. Idempotent,
 *  as `app.mark_exam_ready` is: a ready exam answers the release it pinned.
 *  Throws the database's refusal: 42501, or 23514 for a closed exam, an
 *  archived project, or a project without a release. */
export async function markReady(ctx: Context, claims: Claims, project: ProjectId): Promise<ReleaseId> {
    return asUser(ctx.sql, claims, async tx => {
        const [r] = await tx<{ id: string }[]>`select app.mark_exam_ready(${project}) as id`;
        if (r === undefined) throw new Error('app.mark_exam_ready returned no row');
        return trustId<ReleaseId>(r.id);
    });
}

/** Closes the exam of `project`: from now on it runs for nobody and neither
 *  it nor the project's dates change any more. Closing a closed exam
 *  changes nothing. Throws 42501 for a caller who may not. */
export async function closeExam(ctx: Context, claims: Claims, project: ProjectId): Promise<void> {
    await asUser(ctx.sql, claims, tx => tx`select app.close_exam(${project})`);
}

/** Turns `project` back into an ordinary project, its exam never marked ready: the
 *  exam and its participants go, the window stays and decides alone who
 *  sees it. Throws 42501, or 23514 for a ready exam, which is closed
 *  instead. */
export async function deleteExam(ctx: Context, claims: Claims, project: ProjectId): Promise<void> {
    await asUser(ctx.sql, claims, tx => tx`select app.delete_exam(${project})`);
}

/** A project's exam as staff see it, on the project's Exam tab. Field names
 *  are the database's. */
export interface StaffExam {
    /** The exam's start: the project's `available_after`. Each participant's
     *  is this moved by their start shift. */
    readonly start: Date;
    /** The exam's deadline: the project's. Each participant's is this moved
     *  by their shift, plus their extra time. */
    readonly deadline: Date;
    /** The exam's close: the project's `closes_at`, likewise. */
    readonly closes_at: Date;
    /** When it was marked ready (its release pinned); null while it is not. */
    readonly ready_at: Date | null;
    /** When staff closed it; null while they have not. */
    readonly closed_at: Date | null;
    /** Whether it has live telemetry (proctoring); fixed once it is ready. */
    readonly telemetry: boolean;
    /** Its revision: counts every change to it, its dates, title or participants. */
    readonly revision: number;
    /** The revision the collector last accepted; null until it accepted any
     *  (#lib/proctoring `proctoringStateOf` compares the two). */
    readonly collector_revision: number | null;
    /** Whether the collector made its exam session (stored by `app.set_exam_session`). */
    readonly has_session: boolean;
    /** The collector's exam session, for its status; null until it made one. */
    readonly session_ref: string | null;
    /** The release pinned by marking it ready, and its label ('' for none); null while not ready. */
    readonly release_id: ReleaseId | null;
    readonly release_label: string | null;
    /** How many participants it has. */
    readonly participants: number;
    /** The earliest start among its participants (the exam's own when it
     *  has none): from then on, somebody may be working. */
    readonly first_start: Date;
    /** The latest close among its participants (the exam's own when it has
     *  none): until then, somebody may still be working. */
    readonly last_closes_at: Date;
}

/** The exam of `project` as staff see it, or null when the project is no
 *  exam or the caller cannot read it (the `exam` policy decides: staff of
 *  its edition only). */
export async function staffExam(tx: Tx, project: ProjectId): Promise<StaffExam | null> {
    const [row] = await tx<StaffExam[]>`
    select p.available_after as start, p.deadline, p.closes_at, x.ready_at, x.closed_at, x.telemetry, x.release_id, r.label as release_label,
           x.revision::float8 as revision, x.collector_revision::float8 as collector_revision, x.session_ref is not null as has_session, x.session_ref,
           (select count(*)::int from exam_participant ep where ep.project_id = x.project_id) as participants,
           p.available_after + coalesce((select min(ep.start_shift) from exam_participant ep where ep.project_id = x.project_id), interval '0') as first_start,
           p.closes_at + coalesce((select max(ep.start_shift + ep.extra_time) from exam_participant ep where ep.project_id = x.project_id), interval '0') as last_closes_at
    from exam x
    join project p on p.project_id = x.project_id
    left join project_release r on r.release_id = x.release_id
    where x.project_id = ${project}`;
    return row ?? null;
}

/** One student of the edition on an exam's Participants section. */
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
    /** How far their window is moved, in whole seconds, negative for
     *  earlier; 0 when they are not a participant. */
    readonly shift_sec: number;
    /** Their own start, deadline and close (the exam's moved by their shift,
     *  plus their extra time on the last two), as `app.exam_window_for` gives
     *  them; null when they are not a participant. */
    readonly own_start: Date | null;
    readonly own_deadline: Date | null;
    readonly own_closes_at: Date | null;
}

/** Every student of `edition`, by address, with where they stand in the exam of `project`. */
export async function examStudents(tx: Tx, edition: EditionId, project: ProjectId): Promise<ExamStudent[]> {
    return tx<ExamStudent[]>`
    select en.email, en.user_id, u.full_name, u.github_login, ep.user_id is not null as included,
           coalesce(extract(epoch from ep.extra_time), 0)::int as extra_sec, coalesce(extract(epoch from ep.start_shift), 0)::int as shift_sec,
           w.start as own_start, w.deadline as own_deadline, w.closes_at as own_closes_at
    from enrollment en
    left join app_user u on u.user_id = en.user_id
    left join exam_participant ep on ep.project_id = ${project} and ep.user_id = en.user_id
    left join lateral app.exam_window_for(${project}, en.user_id) w on ep.user_id is not null
    where en.edition_id = ${edition} and en.role = 'student'
    order by en.email`;
}

/** What reading an exam form gives: the input, or why not, in a sentence. */
export type ExamForm = { readonly ok: true; readonly input: ExamInput } | { readonly ok: false; readonly why: string };

/** Reads the forms that make a project an exam ("Make this an exam" on the
 *  project's Settings tab, which posts the project's saved dates, and "This
 *  is an exam" on the new project page): `available_after` (the start),
 *  `deadline` and `closes_at`, the project's own fields (#lib/ProjectDates),
 *  as wall times in the form's `zone`, each keeping the instant in its
 *  `…_was` field when its text is unchanged (#lib/wall-time); and `telemetry` (`true` or not: the
 *  proctoring checkbox, shown only where proctoring is configured, and a
 *  hidden `false` elsewhere). An empty close is the deadline plus five
 *  minutes. The caller turns `telemetry` off where proctoring is not
 *  configured (`withoutProctoring`).
 *
 *  Automatic submission and the warnings before the deadline are not the
 *  exam's: they are each person's own IDE settings (decided 2026-12-22),
 *  so no page asks for them and no exam stores them. */
export function examFormOf(form: FormData): ExamForm {
    const zone = text(form, 'zone');
    if (!isZone(zone)) return { ok: false, why: 'This page is out of date: reload it and save again.' };
    const read = (name: string): Reading => {
        const was = new Date(text(form, `${name}_was`));
        return instantOf(text(form, name), zone, Number.isNaN(was.getTime()) ? null : was);
    };
    const start = read('available_after');
    if (!start.ok) return start;
    if (start.at === null) return { ok: false, why: 'An exam needs a start.' };
    const deadline = read('deadline');
    if (!deadline.ok) return deadline;
    if (deadline.at === null) return { ok: false, why: 'An exam needs a deadline.' };
    const closesAt = read('closes_at');
    if (!closesAt.ok) return closesAt;
    if (deadline.at <= start.at) return { ok: false, why: 'The deadline must come after the start.' };
    if (closesAt.at !== null && closesAt.at < deadline.at) return { ok: false, why: 'The exam cannot close before its deadline.' };
    return {
        ok: true,
        input: {
            start: start.at,
            deadline: deadline.at,
            closesAt: closesAt.at,
            telemetry: text(form, 'telemetry') === 'true',
        },
    };
}

/** How "Start now" and "Delay by…" move an exam. */
export type Shift = { readonly kind: 'now' } | { readonly kind: 'delay'; readonly ms: number };

/** Moves the exam of `project`'s three times (the project's window) as
 *  `shift` says, keeping its settings, through `app.edit_exam`, in one
 *  transaction with reading them. The read takes no lock: `authenticated`
 *  may not `select … for update` a table it cannot update (that was a 403
 *  for every delay), and `app.edit_exam` locks the project itself, so two
 *  shifts take turns at the write. Throws a 404 when the caller cannot
 *  read the exam, else the database's refusal as `editExam` does. */
export async function shiftExam(ctx: Context, claims: Claims, project: ProjectId, shift: Shift): Promise<void> {
    await asUser(ctx.sql, claims, async tx => {
        const [x] = await tx<{ start: Date; deadline: Date; closes_at: Date; telemetry: boolean; now: Date }[]>`
          select p.available_after as start, p.deadline, p.closes_at, x.telemetry, now() as now
          from exam x join project p on p.project_id = x.project_id where x.project_id = ${project}`;
        if (x === undefined) error(404, 'No such exam.');
        const was = { start: x.start, deadline: x.deadline, closesAt: x.closes_at };
        const to = shift.kind === 'now' ? startingAt(was, x.now) : shiftedBy(was, shift.ms);
        await tx`
      select app.edit_exam(${project}, ${to.start}, ${to.deadline}, ${to.closesAt}::timestamptz, ${x.telemetry})`;
    });
}

/** Turns the exam of `project`'s telemetry (proctoring) on or off, keeping
 *  its dates, through `app.edit_exam`, in one transaction with reading them,
 *  as `shiftExam` does. Throws a 404 when the caller cannot read the exam,
 *  else the database's refusal: 23514 once the exam is ready (or closed),
 *  since participants' IDEs may already have read the choice. The caller
 *  refuses turning it on where proctoring is not configured. */
export async function setExamTelemetry(ctx: Context, claims: Claims, project: ProjectId, telemetry: boolean): Promise<void> {
    await asUser(ctx.sql, claims, async tx => {
        const [x] = await tx<{ start: Date; deadline: Date; closes_at: Date }[]>`
          select p.available_after as start, p.deadline, p.closes_at
          from exam x join project p on p.project_id = x.project_id where x.project_id = ${project}`;
        if (x === undefined) error(404, 'No such exam.');
        await tx`
      select app.edit_exam(${project}, ${x.start}, ${x.deadline}, ${x.closes_at}::timestamptz, ${telemetry})`;
    });
}

/** `input` with telemetry off where proctoring is not configured: an exam
 *  made with telemetry there would carry a promise of proctoring that
 *  nothing keeps (its settings give no token), and would get an exam session
 *  the day proctoring is configured, without anybody having chosen it then. */
export const withoutProctoring = (ctx: Context, input: ExamInput): ExamInput => (ctx.config.telemetry === null ? { ...input, telemetry: false } : input);
