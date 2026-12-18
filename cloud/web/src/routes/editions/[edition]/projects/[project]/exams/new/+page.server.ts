import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { uuidOf, type EditionId, type ExamId, type ProjectId } from '#lib/ids.ts';
import { asUser, refusalOf } from '#lib/server/db.ts';
import { requireClaims, withContext } from '#lib/server/context.ts';
import { createExam, examFormOf, requireExams } from '#lib/server/exams.ts';

function ids(params: { edition: string; project: string }): { edition: EditionId; project: ProjectId } {
    const edition = uuidOf<EditionId>(params.edition);
    const project = uuidOf<ProjectId>(params.project);
    if (edition === null || project === null) error(404, 'No such project.');
    return { edition, project };
}

/** The New exam page: the project it is a sitting of, for the breadcrumb.
 *  A 404 while exams are off, for parameters that are not uuids, for a
 *  project that is not in the edition the address names, and for anybody
 *  who may not manage the edition's exams (`app.may_manage_exams`), so a
 *  student learns nothing; the login page for nobody. */
export const load: PageServerLoad = async event => {
    const claims = requireClaims(event);
    const { edition, project } = ids(event.params);
    return withContext(async ctx => {
        requireExams(ctx);
        const p = await asUser(ctx.sql, claims, async tx => {
            const [row] = await tx<{ project_id: ProjectId; edition_id: EditionId; title: string; course_code: string; edition_label: string; can_manage: boolean }[]>`
        select p.project_id, p.edition_id, p.title, c.code as course_code, e.label as edition_label, app.may_manage_exams(p.edition_id) as can_manage
        from project p join course_edition e on e.edition_id = p.edition_id join course c on c.course_id = e.course_id
        where p.project_id = ${project} and p.edition_id = ${edition} and p.archived_at is null`;
            return row;
        });
        if (p === undefined || !p.can_manage) error(404, 'No such project.');
        return { project: p };
    });
};

export const actions: Actions = {
    /** A new exam of this project from the form (`examFormOf`), through
     *  `app.create_exam`, which decides who may (staff of the edition) and
     *  makes every student of the edition with an account a participant.
     *  A form that does not read is a 400 that says why; a refusal is the
     *  database's status and sentence. Answers with a 303 to the new exam's
     *  page. A 404 while exams are off. */
    create: async event => {
        const claims = requireClaims(event);
        const { edition, project } = ids(event.params);
        const form = await event.request.formData();
        const read = examFormOf(form);
        if (!read.ok) return fail(400, { error: read.why });
        let exam: ExamId;
        try {
            exam = await withContext(async ctx => {
                requireExams(ctx);
                return createExam(ctx, claims, project, read.input);
            });
        } catch (e) {
            const { status, message } = refusalOf('exams', e);
            return fail(status, { error: message });
        }
        redirect(303, `/editions/${edition}/projects/${project}/exams/${exam}`);
    },
};
