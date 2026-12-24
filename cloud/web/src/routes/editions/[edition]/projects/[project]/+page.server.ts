import { error, fail, redirect } from '@sveltejs/kit';
import { TEMPLATES, type Template } from '#lib/templates.ts';
import type { Actions, PageServerLoad } from './$types';
import { trustId, uuidOf, type EditionId, type ProjectId, type ReleaseId, type TokenId, type UserId } from '#lib/ids.ts';
import { handInOf, type EnrolledStudent, type Release, type SubmissionRow } from '#lib/hand-ins.ts';
import { AUTO_SUBMISSION_GRACE_SECONDS } from '#lib/lateness.ts';
import { asUser, refusalOf } from '#lib/server/db.ts';
import { text } from '#lib/server/form.ts';
import { requireClaims, withContext } from '#lib/server/context.ts';
import { acceptSubmission } from '#lib/server/submissions.ts';
import { archiveProject, deleteProject } from '#lib/server/projects.ts';
import {
    markReady,
    closeExam,
    createExam,
    deleteExam,
    examFormOf,
    examStudents,
    myExamRows,
    removeParticipant,
    requireExams,
    setExamTelemetry,
    setParticipant,
    shiftExam,
    staffExam,
    withoutProctoring,
    type Shift,
} from '#lib/server/exams.ts';
import { dashboardLaunch, sessionStatus, syncCollector } from '#lib/server/proctoring.ts';
import { proctoringStateOf, type ProctoringState } from '#lib/proctoring.ts';
import type { ExamSessionApi } from '@yukibana/telemetry-protocol';
import type { Claims } from '#lib/claims.ts';
import { extraTimeOf, shiftOf } from '#lib/exam-times.ts';
import type { Context } from '#lib/server/context.ts';
import { workerConfig } from '#lib/server/worker.ts';
import { siteOrigin } from '#lib/server/connect.ts';
import { GITHUB_COOKIE, openToken } from '#lib/server/github-cookie.ts';
import { githubFor, installUrlOf, linkOf, linkRepository, unlinkRepository, wantedOf, type LinkView } from '#lib/server/github-link.ts';
import { instantOf, isZone, type Reading } from '#lib/wall-time.ts';

interface ProjectRow {
    project_id: ProjectId;
    edition_id: string;
    course_code: string;
    edition_label: string;
    slug: string;
    title: string;
    kind: string;
    available_after: Date | null;
    deadline: Date | null;
    closes_at: Date | null;
    role: string | null;
    /** app.is_staff: the edition's assistants and owners, and admins. */
    staff: boolean;
    /** app.may_edit_projects: whether the settings and publishing controls
     *  would be accepted, so whether to draw them. */
    can_edit: boolean;
    ready: boolean;
    can_submit: boolean;
    /** When it was archived; null while it is not. Only staff ever see an archived project. */
    archived_at: Date | null;
    /** When the purge deletes it for good; null while it is not archived. */
    deleted_on: Date | null;
    /** app.is_owner, admins included: whether deleting it for good would be accepted. */
    may_delete: boolean;
    /** How many submissions it has, from everyone, as far as the caller may read them. */
    submission_count: number;
    /** The project's newest release, which marking its exam ready would pin, and its label; null for none. Staff only. */
    newest_id: string | null;
    newest_label: string | null;
}

interface StudentRow {
    email: string;
    user_id: string | null;
    full_name: string | null;
    github_login: string | null;
}

interface ReleaseRow {
    release_id: string;
    label: string;
    commit_sha: string | null;
    starter_size: number;
    teacher_size: number;
    uploaded_at: Date;
    uploader: string | null;
    via_token: boolean;
    /** The repository a release by link came from, as its token named it (`owner/name`, which the page links the commit
     *  on GitHub by);
     *  null for any other release. */
    published_from: string | null;
}

/** The Repository section, as the caller may see it. */
interface GitHubSection {
    /** The project's link; null when it has none. */
    link: LinkView | null;
    /** Whether the address asks to change the link (`?relink`). */
    relink: boolean;
    /** The recommended templates (#lib/templates), for an owner; empty for
     *  other staff, who cannot link. */
    templates: readonly Template[];
    /** The App's installation page, where repositories are added to it. */
    install: string;
}

/** The Exam tab's Proctoring section, for staff, where proctoring is
 *  configured and the exam has telemetry. */
interface ProctoringSection {
    /** Where it stands (#lib/proctoring `proctoringStateOf`). */
    state: ProctoringState;
    /** The collector's status of the exam session, read as the page loads;
     *  null without a session, or when the collector did not answer. */
    status: ExamSessionApi.Status | null;
    /** Why there is no status although there is a session: the collector's
     *  failure, in a sentence. Null otherwise. */
    unreachable: string | null;
}

interface TokenRow {
    token_id: string;
    label: string;
    created_at: Date;
    last_used_at: Date | null;
    revoked_at: Date | null;
}

function ids(params: { edition: string; project: string }): { edition: EditionId; project: ProjectId } {
    const edition = uuidOf<EditionId>(params.edition);
    const project = uuidOf<ProjectId>(params.project);
    if (edition === null || project === null) error(404, 'No such project.');
    return { edition, project };
}

/** A project as the caller sees it: the project with the database's
 *  answers to "may this person edit it" and "may they submit now", every
 *  submission they may read (their own for a student, everyone's for
 *  staff), newest first (#lib/hand-ins `HandIn`), for staff the edition's
 *  students and every release by id (`allReleases`, newest first), the
 *  newest 20 releases in full for staff, and the tokens
 *  for an owner (never their secrets, which are not stored). Where the
 *  GitHub App is configured, staff also get the Repository section
 *  (`github`; null otherwise and for students): the link, and what an
 *  owner needs to choose a repository. While exams are on, staff also get
 *  the project's exam (`exam`, null when it is no exam) with every student
 *  of the edition and where they stand in it (`examStudents`), and a
 *  student their own times in it while it is upcoming or running for them
 *  (`myExam`, from `app.my_exams`: start shift and extra time included;
 *  null otherwise); null while exams are off. In an exam project, a
 *  submission is late against its author's own deadline.
 *  GitHub is not asked here: the page
 *  asks `/auth/github/repositories` itself, once a repository is wanted, so
 *  GitHub never slows or fails the page. A 404 for a
 *  project the caller cannot see, for one that is not in the edition the
 *  address names, and for parameters that are not uuids; the login page
 *  for nobody. */
export const load: PageServerLoad = async event => {
    const claims = requireClaims(event);
    const { edition, project } = ids(event.params);
    const app = workerConfig().github;
    return withContext(async ctx => {
        const page = await asUser(ctx.sql, claims, async tx => {
            const [p] = await tx<ProjectRow[]>`
        select p.project_id, p.edition_id, c.code as course_code, e.label as edition_label, p.slug, p.title, p.kind::text as kind, p.available_after, p.deadline, p.closes_at,
               app.role_in(p.edition_id)::text as role,
               app.is_staff(p.edition_id) as staff,
               app.may_edit_projects(p.edition_id) as can_edit,
               app.current_starter(p.project_id) is not null as ready,
               app.can_submit(p.project_id) as can_submit,
               p.archived_at, p.archived_at + app.archive_retention() as deleted_on,
               app.is_owner(p.edition_id) as may_delete,
               (select count(*) from submission s where s.project_id = p.project_id)::int as submission_count,
               n.release_id as newest_id, n.label as newest_label
        from project p
        join course_edition e on e.edition_id = p.edition_id
        join course c on c.course_id = e.course_id
        left join lateral (select r.release_id, r.label from project_release r where r.project_id = p.project_id order by r.seq desc limit 1) n on true
        where p.project_id = ${project} and p.edition_id = ${edition}`;
            if (p === undefined) error(404, 'No such project.');
            // Staff is the database's answer, admins included. Owner is the
            // roster's: it decides tokens and repository links, which publish
            // in an enrolled owner's name and so stay with them.
            const staff = p.staff;
            const owner = p.role === 'owner';
            // Late against the author's own deadline: in an exam, the project's
            // moved by their start shift plus their extra time
            // (`app.exam_window_for`, which answers staff for everyone and a
            // student for themselves); otherwise the project's. An automatic
            // submission has a grace after it (#lib/lateness.ts).
            const rows = await tx<SubmissionRow[]>`
        select s.submission_id, s.submitted_at, s.byte_size, encode(s.sha256, 'hex') as sha256, s.author_id, u.full_name, u.github_login,
               coalesce(s.submitted_at > coalesce(w.deadline, ${p.deadline}::timestamptz) + case when s.trigger = 'auto' then make_interval(secs => ${AUTO_SUBMISSION_GRACE_SECONDS}) else interval '0' end, false) as late, s.base_release_id as base_id, s.trigger::text as trigger
        from submission s
        left join app_user u on u.user_id = s.author_id
        left join lateral app.exam_window_for(s.project_id, s.author_id) w on true
        where s.project_id = ${project}
        order by s.submitted_at desc`;
            const releases = staff
                ? await tx<ReleaseRow[]>`
            select r.release_id, r.label, r.commit_sha, r.starter_size, r.teacher_size, r.uploaded_at,
                   coalesce(u.github_login, u.full_name) as uploader, r.token_id is not null as via_token, r.published_from
            from project_release r left join app_user u on u.user_id = r.uploaded_by
            where r.project_id = ${project} order by r.seq desc limit 20`
                : [];
            const tokens = owner
                ? await tx<TokenRow[]>`
            select token_id, label, created_at, last_used_at, revoked_at from project_token
            where project_id = ${project} order by created_at desc`
                : [];
            // Every student of the edition, whether or not they have sent
            // anything: the staff's submissions table is about who still owes work.
            // The enrolment policy shows staff their edition's rows.
            const students = staff
                ? (
                      await tx<StudentRow[]>`
            select en.email, en.user_id, u.full_name, u.github_login
            from enrollment en left join app_user u on u.user_id = en.user_id
            where en.edition_id = ${p.edition_id} and en.role = 'student'
            order by en.email`
                  ).map((r): EnrolledStudent => ({
                      email: r.email,
                      userId: r.user_id === null ? null : trustId<UserId>(r.user_id),
                      fullName: r.full_name,
                      githubLogin: r.github_login,
                  }))
                : [];
            // Every release, newest first, by id and label: what a submission's
            // version is counted in, and what an assembly in the browser chooses
            // from (#lib/hand-ins/assembled). Empty for a student.
            const all = staff
                ? (
                      await tx<{ release_id: string; label: string }[]>`
            select release_id, label from project_release where project_id = ${project} order by seq desc`
                  ).map((r): Release => ({ releaseId: trustId<ReleaseId>(r.release_id), label: r.label }))
                : [];
            const submissions = rows.map(r => handInOf(r, all));
            const link = app !== null && staff ? await linkOf(tx, project) : null;
            // The registry's address the page tells a workflow to use: the
            // site's canonical origin, not the one this page was opened at. A
            // CI job asks GitHub for a token whose audience is that address,
            // and the registry accepts only its own canonical origin, so a
            // snippet copied from the workers.dev address would publish
            // nothing (docs/cloud/github.md).
            const origin = siteOrigin(workerConfig().siteUrl, event.url);
            // The project's exam, only while exams are on (`EXAMS_ENABLED`):
            // staff get it and where each student stands in it for the Exam
            // tab (null when the project is no exam), a student their own
            // when it is upcoming or running for them, above the starter.
            const examsEnabled = ctx.config.examsEnabled;
            const exam = examsEnabled && staff ? await staffExam(tx, project) : null;
            const examStudentRows = exam !== null ? await examStudents(tx, edition, project) : [];
            const myExam = examsEnabled && !staff ? ((await myExamRows(tx)).find(x => x.projectId === project) ?? null) : null;
            return {
                project: p,
                staff,
                owner,
                submissions,
                students,
                allReleases: all,
                releases,
                tokens,
                link,
                origin,
                examsEnabled,
                exam,
                examStudents: examStudentRows,
                myExam,
            };
        });
        // Proctoring, where it is configured and the exam has telemetry: where
        // it stands, and the collector's status, asked after the database,
        // outside its transaction. A collector that is down never fails the page.
        let proctoring: ProctoringSection | null = null;
        const x = page.exam;
        if (x !== null && x.telemetry && ctx.collector !== null) {
            const state = proctoringStateOf({
                telemetry: x.telemetry,
                readyAt: x.ready_at,
                closedAt: x.closed_at,
                hasSession: x.has_session,
                revision: x.revision,
                collectorRevision: x.collector_revision,
            });
            const read = x.session_ref === null ? null : await sessionStatus(ctx, x.session_ref);
            if (state !== null)
                proctoring = {
                    state,
                    status: read !== null && 'status' in read ? read.status : null,
                    unreachable: read !== null && 'error' in read ? read.error : null,
                };
        }
        const proctoringConfigured = ctx.config.telemetry !== null;
        const { link, ...rest } = { ...page, proctoring, proctoringConfigured };
        if (app === null || !page.staff) return { ...rest, github: null };
        const relink = page.owner && event.url.searchParams.has('relink');
        const section: GitHubSection = { link, relink, templates: page.owner ? TEMPLATES : [], install: installUrlOf(app.slug).toString() };
        return { ...rest, github: section };
    });
};

/** The GitHub App, or null where none is configured, for the actions. */
const githubApp = () => workerConfig().github;
/** What a GitHub action answers where no GitHub App is configured. */
const noGitHub = () => fail(404, { error: 'This registry does not link projects to GitHub.' });

/** A `fail` for a failure of an action's database work: the database's
 *  status and sentence for a refusal, a 500 with a fixed sentence for
 *  anything else (`refusalOf`, which reports it). */
const failing = (e: unknown) => {
    const { status, message } = refusalOf('projects', e);
    return fail(status, { error: message });
};
const httpFailing = (e: unknown) => {
    if (typeof e === 'object' && e !== null && 'status' in e && 'body' in e) {
        const err = e as { status: number; body: { message: string } };
        return fail(err.status, { error: err.body.message });
    }
    return failing(e);
};
/** The form's three times as instants, read in the zone the page wrote them
 *  in (its hidden `zone` field), each keeping the instant it was rendered
 *  from (its hidden `…_was` field) when its text is unchanged
 *  (#lib/wall-time). A form without a zone is a page from before times
 *  carried one, written in the browser's zone, which the Worker cannot
 *  know: it is refused rather than read as UTC, which is the bug it was. */
function timesOf(form: FormData): { ok: true; availableAfter: Date | null; deadline: Date | null; closesAt: Date | null } | { ok: false; why: string } {
    const zone = text(form, 'zone');
    if (!isZone(zone)) return { ok: false, why: 'This page is out of date: reload it and save again.' };
    const read = (name: string): Reading => {
        const was = new Date(text(form, `${name}_was`));
        return instantOf(text(form, name), zone, Number.isNaN(was.getTime()) ? null : was);
    };
    const availableAfter = read('available_after');
    if (!availableAfter.ok) return availableAfter;
    const deadline = read('deadline');
    if (!deadline.ok) return deadline;
    const closesAt = read('closes_at');
    if (!closesAt.ok) return closesAt;
    return { ok: true, availableAfter: availableAfter.at, deadline: deadline.at, closesAt: closesAt.at };
}

/** Runs an exam write with a context, while exams are on (else a 404), and
 *  answers `{ ok: true }` or the `fail` its refusal makes (403 for a caller
 *  who may not, 409 for a state that does not allow it). With `keep`, a
 *  write that changed what the collector holds, the collector is brought
 *  in step once it has committed (#lib/server/proctoring `syncCollector`,
 *  the one place that tells it); a collector that fails does not fail the
 *  write, and the Exam tab then says proctoring is out of date. */
async function examWriting(write: (ctx: Context) => Promise<unknown>, keep: { claims: Claims; project: ProjectId } | null = null) {
    try {
        await withContext(async ctx => {
            requireExams(ctx);
            await write(ctx);
            if (keep !== null) await syncCollector(ctx, keep.claims, keep.project);
        });
    } catch (e) {
        const { status, message } = refusalOf('exams', e);
        return fail(status, { error: message });
    }
    return { ok: true as const };
}

/** The participant a form names (`user_id`), or null when it names nobody. */
const participantOf = (form: FormData): UserId | null => uuidOf<UserId>(text(form, 'user_id'));

/** The project page's forms. Every action requires a signed-in caller and
 *  parameters that are uuids (else a 404), and leaves the decision of who
 *  may to the database. A refusal is a `fail` whose `error` is a sentence
 *  for the person; a failure that is not one is a 500 with a fixed
 *  sentence, reported and not shown (`refusalOf`).
 *
 *  Of the actions, only `update` checks that the project is in the edition the address
 *  names. `submit`, `createToken`, `revokeToken`, `linkRepository` and
 *  `unlinkRepository` check only that the `edition` parameter is a uuid and
 *  act on the project (or token) by its own id, so under another edition's
 *  address they do what they would do under the right one; `load` answers
 *  that address with a 404. Nothing is widened by it: the database decides
 *  by the project, not the address.
 *
 *  The two GitHub actions answer 404 where no GitHub App is configured.
 *
 *  The exam actions (the Exam tab, and Settings for `makeExam`) answer 404 while exams are off and act on
 *  the project's exam by the project's id: `makeExam`, `markReady`,
 *  `closeExam`, `startNow`, `delay`, `deleteExam`,
 *  `include`, `participant`, `setProctoring`, `retryProctoring` and `openDashboard`. A refusal is the database's status and
 *  sentence. Every one that changes what the collector holds (and `update`)
 *  then brings it in step (`syncCollector`), where proctoring is configured. The project's own `update` moves an exam's dates too, under
 *  the same rules (`project_exam_dates`): refused once the exam is closed. */
export const actions: Actions = {
    /** The page's upload form: the `archive` file, through
     *  `acceptSubmission`, with no base release. Answers `{ submitted }`
     *  with what was recorded, or a `fail` with the status
     *  `acceptSubmission` threw. The API route does the same for an IDE. */
    submit: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        const form = await event.request.formData();
        const file = form.get('archive');
        if (!(file instanceof File)) return fail(400, { error: 'Choose a .tar.gz file.' });
        const bytes = new Uint8Array(await file.arrayBuffer());
        try {
            const accepted = await withContext(ctx => acceptSubmission(ctx, claims, project, bytes, null));
            return { submitted: accepted };
        } catch (e) {
            return httpFailing(e);
        }
    },
    /** The Settings form: the title and the three times (`timesOf`). Under
     *  the project policy, which lets only those who may edit the edition's
     *  projects change one. A project the policy hides from the caller, or
     *  that is not in this edition, is a 403 that says nothing changed: an
     *  update that matched no row used to answer `{ ok: true }`. Answers
     *  `{ ok: true }`. */
    update: async event => {
        const claims = requireClaims(event);
        const { edition, project } = ids(event.params);
        const form = await event.request.formData();
        const title = text(form, 'title');
        if (title === '') return fail(400, { error: 'A project needs a title.' });
        const times = timesOf(form);
        if (!times.ok) return fail(400, { error: times.why });
        const { availableAfter, deadline, closesAt } = times;
        let updated: number;
        try {
            updated = await withContext(async ctx => {
                const n = await asUser(ctx.sql, claims, async tx => {
                    const rows = await tx`
          update project set title = ${title}, available_after = ${availableAfter}, deadline = ${deadline}, closes_at = ${closesAt}
          where project_id = ${project} and edition_id = ${edition}
          returning project_id`;
                    return rows.length;
                });
                // An exam's title and dates are the project's: the collector hears of them (nothing happens for a project without one).
                if (n > 0) await syncCollector(ctx, claims, project);
                return n;
            });
        } catch (e) {
            return failing(e);
        }
        if (updated === 0) return fail(403, { error: 'You may not change this project; nothing was saved.' });
        return { ok: true };
    },
    /** "Make this an exam", on the Settings tab: the project's own dates as
     *  the page had them (`examFormOf`), through `app.create_exam`, which
     *  writes them into the project's window and makes every student of the
     *  edition with an account a participant. Redirects to the Exam tab,
     *  which exists only from then on; a refusal stays on Settings. */
    makeExam: async event => {
        const claims = requireClaims(event);
        const { edition, project } = ids(event.params);
        const read = examFormOf(await event.request.formData());
        if (!read.ok) return fail(400, { error: read.why });
        const made = await examWriting(ctx => createExam(ctx, claims, project, withoutProctoring(ctx, read.input)));
        if (!('ok' in made)) return made;
        redirect(303, `/editions/${edition}/projects/${project}?tab=exam`);
    },
    /** Marks the exam ready (`app.mark_exam_ready`): pins the project's newest release.
     *  Idempotent. Refused without a release, for a closed exam or an
     *  archived project. Answers `{ ok: true }`. */
    markReady: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        return examWriting(ctx => markReady(ctx, claims, project), { claims, project });
    },
    /** Closes the exam (`app.close_exam`): it runs for nobody from now on, and
     *  neither it nor the project's dates change any more. Answers `{ ok: true }`. */
    closeExam: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        return examWriting(ctx => closeExam(ctx, claims, project), { claims, project });
    },
    /** "Start now": moves the three times so that the exam starts now and
     *  keeps its length (`shiftExam`). Answers `{ ok: true }`. */
    startNow: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        return examWriting(ctx => shiftExam(ctx, claims, project, { kind: 'now' }), { claims, project });
    },
    /** "Delay by…": moves the three times later by the form's `minutes`, a
     *  whole number from 1 to 10080 (a week), through `shiftExam`. Anything
     *  else is a 400. Answers `{ ok: true }`. */
    delay: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        const minutes = text(await event.request.formData(), 'minutes');
        if (!/^\d+$/.test(minutes) || Number(minutes) < 1 || Number(minutes) > 10_080) return fail(400, { error: 'Delay by a whole number of minutes, from 1 to 10080 (a week).' });
        const shift: Shift = { kind: 'delay', ms: Number(minutes) * 60_000 };
        return examWriting(ctx => shiftExam(ctx, claims, project, shift), { claims, project });
    },
    /** The Proctoring section's switch, on the Exam tab: turns the exam's
     *  telemetry on (`telemetry` is `true`) or off, keeping its dates
     *  (`setExamTelemetry`). The database refuses it once the exam is ready;
     *  turning it on where proctoring is not configured is a 404, as the page
     *  never offers it there. Nothing reaches the collector: its exam session
     *  is made only when the exam is marked ready. Answers `{ ok: true }`. */
    setProctoring: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        const on = text(await event.request.formData(), 'telemetry') === 'true';
        return examWriting(async ctx => {
            if (on && ctx.config.telemetry === null) error(404, 'This registry has no proctoring.');
            await setExamTelemetry(ctx, claims, project, on);
        });
    },
    /** Turns the project back into an ordinary one, its exam never marked ready
     *  (`app.delete_exam`; a ready one is closed instead). Its window
     *  stays, and decides alone who sees it. Answers `{ ok: true }`. */
    deleteExam: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        return examWriting(ctx => deleteExam(ctx, claims, project));
    },
    /** A participant's checkbox: the form's `user_id` sits the exam when
     *  `included` is `true` (`app.set_participant`, with the extra time and
     *  shift the form carries, none when they do not read), and does not
     *  otherwise (`app.remove_participant`). A `user_id` that is not a uuid
     *  is a 400. Answers `{ ok: true }`. */
    include: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        const form = await event.request.formData();
        const who = participantOf(form);
        if (who === null) return fail(400, { error: 'No such student.' });
        const included = text(form, 'included') === 'true';
        const extra = extraTimeOf(text(form, 'extra_minutes'));
        const shift = shiftOf(text(form, 'shift_minutes'));
        return examWriting(
            ctx => (included ? setParticipant(ctx, claims, project, who, extra.ok ? extra.value : 0, shift.ok ? shift.value : 0) : removeParticipant(ctx, claims, project, who)),
            { claims, project },
        );
    },
    /** A participant's extra time and start shift: the form's
     *  `extra_minutes` (whole minutes, empty for none) and `shift_minutes`
     *  (whole minutes, negative for earlier, empty for none) for `user_id`,
     *  through `app.set_participant`, which makes them a participant if they
     *  were not. Answers `{ ok: true }`. */
    participant: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        const form = await event.request.formData();
        const who = participantOf(form);
        if (who === null) return fail(400, { error: 'No such student.' });
        const extra = extraTimeOf(text(form, 'extra_minutes'));
        if (!extra.ok) return fail(400, { error: extra.why });
        const shift = shiftOf(text(form, 'shift_minutes'));
        if (!shift.ok) return fail(400, { error: shift.why });
        return examWriting(ctx => setParticipant(ctx, claims, project, who, extra.value, shift.value), { claims, project });
    },
    /** Retry, on the Exam tab, when proctoring is not set up or out of date:
     *  `syncCollector` again, which makes the exam session if it is missing
     *  (the collector's POST is idempotent on the project's id) or sends the
     *  whole exam. Answers `{ ok: true }`, or a 502 with the collector's
     *  failure; a 404 where proctoring is off. */
    retryProctoring: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        try {
            const outcome = await withContext(async ctx => {
                requireExams(ctx);
                if (ctx.collector === null) return null;
                return syncCollector(ctx, claims, project);
            });
            if (outcome === null) return fail(404, { error: 'This registry has no proctoring.' });
            if (outcome.kind === 'failed') return fail(502, { error: `The collector did not take it: ${outcome.why}` });
        } catch (e) {
            return failing(e);
        }
        return { ok: true };
    },
    /** Open dashboard, on the Exam tab: a launch token for the signed-in
     *  member of staff, and a 303 to the exam session's dashboard with it in
     *  the fragment (`dashboardLaunch`, which asks `app.open_exam_dashboard`
     *  whether they may, and audits it). A student, or anybody else who is
     *  not staff of the edition, is refused (403), as is an exam without a
     *  session (409); a 404 where proctoring is off. The redirect leaves the
     *  site for the dashboard's own origin, which is named, as SvelteKit
     *  requires: the address the collector answered when it made the session. */
    openDashboard: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        let url: URL | null;
        try {
            url = await withContext(async ctx => {
                requireExams(ctx);
                if (ctx.collector === null) return null;
                return dashboardLaunch(ctx, claims, project, siteOrigin(ctx.config.siteUrl, event.url));
            });
        } catch (e) {
            return failing(e);
        }
        if (url === null) return fail(404, { error: 'This registry has no proctoring.' });
        redirect(303, url.toString(), { external: [url.origin] });
    },
    /** Archives the project when the form's `archived` is `true`, and restores it otherwise, through
     *  `app.archive_project`, staff only. Archiving answers with a 303 to the edition's project list, its Archived group open, where it can be
     *  restored; restoring answers `{ ok: true }`. */
    archive: async event => {
        const claims = requireClaims(event);
        const { edition, project } = ids(event.params);
        const archived = (await event.request.formData()).get('archived') === 'true';
        try {
            await withContext(ctx => archiveProject(ctx.sql, claims, project, archived));
        } catch (e) {
            return failing(e);
        }
        if (archived) redirect(303, `/editions/${edition}?archived#archived`);
        return { ok: true };
    },
    /** Deletes the archived project for good through `deleteProject`: owners only (403), archived only (409).
     *  Answers with a 303 to the edition. */
    delete: async event => {
        const claims = requireClaims(event);
        const { edition, project } = ids(event.params);
        try {
            await withContext(ctx => deleteProject(ctx, claims, project));
        } catch (e) {
            return failing(e);
        }
        redirect(303, `/editions/${edition}?archived#archived`);
    },
    /** A new project token labelled `label` (`ci` when empty), through
     *  `app.create_project_token`, owners only. Answers `{ token }` with the
     *  label and the secret, which is shown this once and stored nowhere. */
    createToken: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        const form = await event.request.formData();
        const label = text(form, 'label') || 'ci';
        try {
            const secret = await withContext(ctx =>
                asUser(ctx.sql, claims, async tx => {
                    const [row] = await tx<{ secret: string }[]>`select app.create_project_token(${project}, ${label}) as secret`;
                    if (row === undefined) throw new Error('no token returned');
                    return row.secret;
                }),
            );
            return { token: { label, secret } };
        } catch (e) {
            return failing(e);
        }
    },
    /** Revokes the token `token_id` through `app.revoke_project_token`,
     *  which takes it from an owner of the token's own project. That need
     *  not be the project in the address: the function decides by the
     *  token. An id that is not a uuid is a 400. Answers `{ ok: true }`. */
    revokeToken: async event => {
        const claims = requireClaims(event);
        ids(event.params);
        const form = await event.request.formData();
        const token = uuidOf<TokenId>(text(form, 'token_id'));
        if (token === null) return fail(400, { error: 'No such token.' });
        try {
            await withContext(ctx => asUser(ctx.sql, claims, tx => tx`select app.revoke_project_token(${token})`));
        } catch (e) {
            return failing(e);
        }
        return { ok: true };
    },
    /** Links the project to the repository the form names (`repository_id`
     *  from the picker, or a typed `repository`, `owner/name`), with this
     *  browser's GitHub connection, through `linkRepository`
     *  (#lib/server/github-link): GitHub must show the person admin or
     *  maintain on it, and `app.link_repository` decides whether they may
     *  link this project. Without a connection sealed for this person it is
     *  a 400 that says to connect (and a cookie sealed for somebody else is
     *  deleted). The connection stays for its fifteen minutes, for the
     *  next link. Answers `{ linked }` with the repository's `owner/name`. */
    linkRepository: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        const app = githubApp();
        if (app === null) return noGitHub();
        const form = await event.request.formData();
        const wanted = wantedOf(text(form, 'repository_id'), text(form, 'repository'));
        if (typeof wanted === 'string') return fail(400, { error: wanted });
        const { github, key } = await githubFor(app);
        const held = event.cookies.get(GITHUB_COOKIE);
        const token = await openToken(held, claims.sub, key, new Date());
        if (token === null) {
            if (held !== undefined) event.cookies.delete(GITHUB_COOKIE, { path: '/' });
            return fail(400, { error: 'Connect GitHub first: a connection lasts fifteen minutes, in the browser it was made in.' });
        }
        const linked = await withContext(ctx => linkRepository(ctx.sql, claims, project, github, token, wanted));
        if (!linked.ok) return fail(linked.status, { error: linked.message });
        return { linked: linked.repository };
    },
    /** Unlinks the project's repository through `app.unlink_repository`,
     *  owners only; a project with no link is a 404. Releases already
     *  published stay. Answers `{ unlinked: true }`. */
    unlinkRepository: async event => {
        const claims = requireClaims(event);
        const { project } = ids(event.params);
        if (githubApp() === null) return noGitHub();
        try {
            await withContext(ctx => unlinkRepository(ctx.sql, claims, project));
        } catch (e) {
            return failing(e);
        }
        return { unlinked: true };
    },
};
