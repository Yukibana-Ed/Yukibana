import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { uuidOf, type ProjectId } from '#lib/ids.ts';
import { answering, requireBearer, withContext } from '#lib/server/context.ts';
import { examSettings, requireExams } from '#lib/server/exams.ts';

/** The caller's settings for the project's exam (`ExamSettings` of
 *  @yukibana/config, contract 1 of docs/exams/design.md), what the IDE
 *  polls. A project has at most one exam, so the project names it. Bearer
 *  only: the settings will carry a telemetry token, and a cookie must never
 *  yield one (design, "Registry model"). A 404 while exams are off, for a
 *  project that is no exam, and for an exam the caller does not sit. Never
 *  cached: `serverTime` is now. */
export const GET: RequestHandler = async event =>
    withContext(async ctx => {
        requireExams(ctx);
        const claims = requireBearer(event);
        const project = uuidOf<ProjectId>(event.params.project);
        if (project === null) error(404, 'No such exam.');
        const settings = await answering('api/projects/exam/settings', () => examSettings(ctx, claims, project));
        return json(settings, { headers: { 'cache-control': 'private, no-store' } });
    });
