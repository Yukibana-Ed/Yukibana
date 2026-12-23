import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { answering, requireClaims, withContext } from '#lib/server/context.ts';
import { myExams, requireExams } from '#lib/server/exams.ts';

/** The caller's upcoming and running exams (`ExamJson`), by their own start,
 *  each named by its project's id.
 *  A 404 while exams are off. A read: a session cookie will do. */
export const GET: RequestHandler = async event =>
    withContext(async ctx => {
        requireExams(ctx);
        const claims = requireClaims(event);
        return json(await answering('api/exams', () => myExams(ctx, claims)));
    });
