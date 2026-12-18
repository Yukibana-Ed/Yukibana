import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { trustId, uuidOf, type EditionId, type ExamId, type ProjectId, type ReleaseId, type UserId } from '#lib/ids.ts';
import { handInOf, type Release } from '#lib/hand-ins.ts';
import { extraTimeOf } from '#lib/exam-times.ts';
import { asUser, refusalOf } from '#lib/server/db.ts';
import { text } from '#lib/server/form.ts';
import { requireClaims, withContext } from '#lib/server/context.ts';
import type { Context } from '#lib/server/context.ts';
import {
    armExam,
    closeExam,
    deleteExam,
    editExam,
    examFormOf,
    examStudents,
    examSubmissions,
    removeParticipant,
    requireExams,
    setParticipant,
    shiftExam,
    staffExam,
    type Shift,
} from '#lib/server/exams.ts';

function ids(params: { edition: string; project: string; exam: string }): { edition: EditionId; project: ProjectId; exam: ExamId } {
    const edition = uuidOf<EditionId>(params.edition);
    const project = uuidOf<ProjectId>(params.project);
    const exam = uuidOf<ExamId>(params.exam);
    if (edition === null || project === null || exam === null) error(404, 'No such exam.');
    return { edition, project, exam };
}

interface ProjectHead {
    project_id: ProjectId;
    edition_id: EditionId;
    slug: string;
    title: string;
    course_code: string;
    edition_label: string;
    archived_at: Date | null;
    /** The project's newest release, which arming would pin, and its label; null for none, when arming is refused. */
    newest_id: string | null;
    newest_label: string | null;
}

/** An exam as staff see it: the project it is a sitting of, the exam with
 *  its pinned release, every student of the edition with where they stand
 *  in it (`students`), the submissions made in it, late against each
 *  author's own deadline (#lib/hand-ins `HandIn`), and the project's
 *  releases by id, newest first, for what those were built on. Only staff
 *  of the edition read an exam (the `exam` policy), so for anybody else, as
 *  for an exam of another project, a project of another edition, parameters
 *  that are not uuids, and while exams are off, it is a 404; the login page
 *  for nobody. */
export const load: PageServerLoad = async event => {
    const claims = requireClaims(event);
    const { edition, project, exam } = ids(event.params);
    return withContext(async ctx => {
        requireExams(ctx);
        return asUser(ctx.sql, claims, async tx => {
            const [p] = await tx<ProjectHead[]>`
        select p.project_id, p.edition_id, p.slug, p.title, c.code as course_code, e.label as edition_label, p.archived_at,
               n.release_id as newest_id, n.label as newest_label
        from project p
        join course_edition e on e.edition_id = p.edition_id
        join course c on c.course_id = e.course_id
        left join lateral (select r.release_id, r.label from project_release r where r.project_id = p.project_id order by r.seq desc limit 1) n on true
        where p.project_id = ${project} and p.edition_id = ${edition}`;
            if (p === undefined) error(404, 'No such exam.');
            const x = await staffExam(tx, project, exam);
            if (x === null) error(404, 'No such exam.');
            const students = await examStudents(tx, edition, exam);
            const releases = (
                await tx<{ release_id: string; label: string }[]>`
        select release_id, label from project_release where project_id = ${project} order by seq desc`
            ).map((r): Release => ({ releaseId: trustId<ReleaseId>(r.release_id), label: r.label }));
            const submissions = (await examSubmissions(tx, exam)).map(r => handInOf(r, releases));
            return { project: p, exam: x, students, submissions, releases };
        });
    });
};

/** A `fail` for a failure of an action's database work: the database's
 *  status and sentence for a refusal (403 for a caller who may not, 409 for
 *  a state that does not allow it), a 500 with a fixed sentence otherwise. */
const failing = (e: unknown) => {
    const { status, message } = refusalOf('exams', e);
    return fail(status, { error: message });
};

/** Runs `write` with a context, while exams are on (else a 404), and answers
 *  `{ ok: true }` or the `fail` its refusal makes. */
async function writing(write: (ctx: Context) => Promise<unknown>) {
    try {
        await withContext(async ctx => {
            requireExams(ctx);
            await write(ctx);
        });
    } catch (e) {
        return failing(e);
    }
    return { ok: true as const };
}

/** The participant a form names (`user_id`), or null when it names nobody. */
const participantOf = (form: FormData): UserId | null => uuidOf<UserId>(text(form, 'user_id'));

/** The exam page's forms. Every action requires a signed-in caller and
 *  parameters that are uuids (else a 404), answers 404 while exams are off,
 *  and leaves who may to the database, whose functions act on the exam by
 *  its own id: under another project's address one does what it would do
 *  under the right one, and `load` answers that address with a 404. A
 *  refusal is a `fail` whose `error` is a sentence for the person. */
export const actions: Actions = {
    /** Arms the exam (`app.arm_exam`): pins the project's newest release.
     *  Idempotent. Refused without a release, for a closed exam or an
     *  archived project. Answers `{ ok: true }`. */
    arm: async event => {
        const claims = requireClaims(event);
        const { exam } = ids(event.params);
        return writing(ctx => armExam(ctx, claims, exam));
    },
    /** Closes the exam (`app.close_exam`): it runs for nobody from now on and
     *  can no longer change. Answers `{ ok: true }`. */
    close: async event => {
        const claims = requireClaims(event);
        const { exam } = ids(event.params);
        return writing(ctx => closeExam(ctx, claims, exam));
    },
    /** "Start now": moves the three times so that the exam starts now and
     *  keeps its length (`shiftExam`). Answers `{ ok: true }`. */
    startNow: async event => {
        const claims = requireClaims(event);
        const { exam } = ids(event.params);
        return writing(ctx => shiftExam(ctx, claims, exam, { kind: 'now' }));
    },
    /** "Delay by…": moves the three times later by the form's `minutes`, a
     *  whole number from 1 to 10080 (a week), through `shiftExam`. Anything
     *  else is a 400. Answers `{ ok: true }`. */
    delay: async event => {
        const claims = requireClaims(event);
        const { exam } = ids(event.params);
        const minutes = text(await event.request.formData(), 'minutes');
        if (!/^\d+$/.test(minutes) || Number(minutes) < 1 || Number(minutes) > 10_080) return fail(400, { error: 'Delay by a whole number of minutes, from 1 to 10080 (a week).' });
        const shift: Shift = { kind: 'delay', ms: Number(minutes) * 60_000 };
        return writing(ctx => shiftExam(ctx, claims, exam, shift));
    },
    /** The Settings form (`examFormOf`), through `app.edit_exam`, also while
     *  the exam runs; every participant's IDE sees the change at its next
     *  poll. Answers `{ ok: true }`. */
    update: async event => {
        const claims = requireClaims(event);
        const { exam } = ids(event.params);
        const read = examFormOf(await event.request.formData());
        if (!read.ok) return fail(400, { error: read.why });
        return writing(ctx => editExam(ctx, claims, exam, read.input));
    },
    /** Deletes the exam, which was never armed (`app.delete_exam`; an armed
     *  one is closed instead). Answers with a 303 to the project's Exams tab. */
    delete: async event => {
        const claims = requireClaims(event);
        const { edition, project, exam } = ids(event.params);
        const done = await writing(ctx => deleteExam(ctx, claims, exam));
        if (!('ok' in done)) return done;
        redirect(303, `/editions/${edition}/projects/${project}?tab=exams`);
    },
    /** A participant's checkbox: the form's `user_id` sits the exam when
     *  `included` is `true` (`app.set_participant`, no extra time, or the
     *  extra time they have kept), and does not otherwise
     *  (`app.remove_participant`). A `user_id` that is not a uuid is a 400.
     *  Answers `{ ok: true }`. */
    include: async event => {
        const claims = requireClaims(event);
        const { exam } = ids(event.params);
        const form = await event.request.formData();
        const who = participantOf(form);
        if (who === null) return fail(400, { error: 'No such student.' });
        const included = text(form, 'included') === 'true';
        const extra = extraTimeOf(text(form, 'extra_minutes'));
        const seconds = extra.ok ? extra.value : 0;
        return writing(ctx => (included ? setParticipant(ctx, claims, exam, who, seconds) : removeParticipant(ctx, claims, exam, who)));
    },
    /** A participant's extra time: the form's `extra_minutes` (whole
     *  minutes, empty for none) for `user_id`, through `app.set_participant`,
     *  which makes them a participant if they were not. Answers `{ ok: true }`. */
    extraTime: async event => {
        const claims = requireClaims(event);
        const { exam } = ids(event.params);
        const form = await event.request.formData();
        const who = participantOf(form);
        if (who === null) return fail(400, { error: 'No such student.' });
        const extra = extraTimeOf(text(form, 'extra_minutes'));
        if (!extra.ok) return fail(400, { error: extra.why });
        return writing(ctx => setParticipant(ctx, claims, exam, who, extra.value));
    },
};
