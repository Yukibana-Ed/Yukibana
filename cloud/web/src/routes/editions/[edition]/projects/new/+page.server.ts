import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { uuidOf, type EditionId, type ProjectId } from '#lib/ids.ts';
import { KINDS, type Kind } from '#lib/kinds.ts';
import { TEMPLATES } from '#lib/templates.ts';
import { asUser, refusalOf, statusOf } from '#lib/server/db.ts';
import { createProject } from '#lib/server/projects.ts';
import { text } from '#lib/server/form.ts';
import { requireClaims, withContext } from '#lib/server/context.ts';
import { examFormOf, requireExams, withoutProctoring, type ExamInput } from '#lib/server/exams.ts';
import { workerConfig } from '#lib/server/worker.ts';
import { githubFor, installUrlOf, provenRepository, wantedOf } from '#lib/server/github-link.ts';
import { GITHUB_COOKIE, openToken } from '#lib/server/github-cookie.ts';
import type { Repository } from '#lib/server/github.ts';

const editionOf = (param: string): EditionId => {
    const id = uuidOf<EditionId>(param);
    if (id === null) error(404, 'No such edition.');
    return id;
};

/** The New project page: the edition it is in, the kinds, and, where the
 *  GitHub App is configured and the caller is an owner on the edition's
 *  roster (the only people `app.link_repository` lets link), the templates
 *  and the App's installation page (`github`; null otherwise: the project
 *  is then made without a repository). Nothing is asked of GitHub here: the
 *  page asks `/auth/github/repositories` itself, once a repository is
 *  wanted. `examsEnabled` says whether to offer "This is an exam", and `proctoring` whether to offer telemetry with it (only where proctoring is configured). A 404 for an edition the caller cannot see or may not add
 *  projects to; the login page for nobody. */
export const load: PageServerLoad = async event => {
    const claims = requireClaims(event);
    const edition = editionOf(event.params.edition);
    const app = workerConfig().github;
    const [head, examsEnabled, proctoring] = await withContext(async ctx => [
        await asUser(ctx.sql, claims, async tx => {
            const [h] = await tx<{ edition_id: EditionId; label: string; code: string; title: string; can_edit: boolean; roster_owner: boolean }[]>`
        select e.edition_id, e.label, c.code, e.title, app.may_edit_projects(e.edition_id) as can_edit,
               coalesce(app.role_in(e.edition_id) = 'owner', false) as roster_owner
        from course_edition e join course c on c.course_id = e.course_id
        where e.edition_id = ${edition}`;
            return h;
        }),
        ctx.config.examsEnabled,
        ctx.config.telemetry !== null,
    ]);
    if (head === undefined || !head.can_edit) error(404, 'No such edition.');
    return {
        edition: { edition_id: head.edition_id, label: head.label, code: head.code, title: head.title },
        kinds: KINDS,
        examsEnabled,
        proctoring,
        github: app !== null && head.roster_owner ? { templates: TEMPLATES, install: installUrlOf(app.slug).toString() } : null,
    };
};

export const actions: Actions = {
    /** A new project in this edition, from `slug` (lowercased; letters,
     *  digits and dashes, starting with a letter or digit, at most 64),
     *  `title` and `kind` (one of `KINDS`), inserted under the project
     *  policy, which takes it only from those who may edit the edition's
     *  projects. A slug the edition has is a 409.
     *
     *  With `repository_id` (from the picker), the project is linked to that
     *  repository in the same transaction: this browser's GitHub connection
     *  must be sealed for the person (else a 400 that says to connect), GitHub
     *  must show them admin or maintain on it (`provenRepository`), and
     *  `app.link_repository` must take it (owners only); any refusal makes
     *  nothing. The connection stays for its fifteen minutes, so the next
     *  project needs no Connect.
     *
     *  With `exam` checked ("This is an exam"), the exam's fields
     *  (`examFormOf`: the dates, which become the project's window, required)
     *  make it an exam in the same transaction; a form that does not read is
     *  a 400 that says why, and 404 while exams are off.
     *
     *  Answers with a 303 to the new project's Releases tab (its Exam tab for
     *  an exam), or, with
     *  `answer=id` (the page creating a repository on GitHub first, which
     *  links once it exists), `{ project }`, its id. */
    create: async event => {
        const claims = requireClaims(event);
        const edition = editionOf(event.params.edition);
        const form = await event.request.formData();
        const slug = text(form, 'slug').toLowerCase();
        const title = text(form, 'title');
        const kind = text(form, 'kind');
        const values = { slug, title, kind };
        if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) return fail(400, { ...values, error: 'A slug is lowercase letters, digits and dashes: it names the folder students unpack.' });
        if (title === '') return fail(400, { ...values, error: 'A project needs a title.' });
        if (!(KINDS as readonly string[]).includes(kind)) return fail(400, { ...values, error: 'Unknown project kind.' });
        let exam: ExamInput | null = null;
        if (form.get('exam') !== null) {
            const read = examFormOf(form);
            if (!read.ok) return fail(400, { ...values, error: read.why });
            exam = read.input;
        }
        let repository: Repository | null = null;
        const repositoryId = text(form, 'repository_id');
        if (repositoryId !== '') {
            const app = workerConfig().github;
            if (app === null) return fail(404, { ...values, error: 'This registry does not link projects to GitHub.' });
            const wanted = wantedOf(repositoryId, '');
            if (typeof wanted === 'string') return fail(400, { ...values, error: wanted });
            const { github, key } = await githubFor(app);
            const token = await openToken(event.cookies.get(GITHUB_COOKIE), claims.sub, key, new Date());
            if (token === null) return fail(400, { ...values, error: 'Connect GitHub again: a connection lasts fifteen minutes.' });
            const proven = await provenRepository(github, token, wanted);
            if (!proven.ok) return fail(proven.status, { ...values, error: proven.message });
            repository = proven.repository;
        }
        let project: ProjectId;
        try {
            project = await withContext(ctx => {
                if (exam !== null) requireExams(ctx);
                return createProject(ctx.sql, claims, edition, { slug, title, kind: kind as Kind }, repository, exam === null ? null : withoutProctoring(ctx, exam));
            });
        } catch (e) {
            // The one refusal a person can fix by typing something else: the
            // constraint's own sentence names an index, not the slug.
            if (statusOf(e).code === '23505') return fail(409, { ...values, error: `This edition already has a project called "${slug}". Choose another slug.` });
            const { status, message } = refusalOf('projects', e);
            return fail(status, { ...values, error: message });
        }
        if (text(form, 'answer') === 'id') return { project };
        redirect(303, `/editions/${edition}/projects/${project}?tab=${exam === null ? 'releases' : 'exam'}`);
    },
};
