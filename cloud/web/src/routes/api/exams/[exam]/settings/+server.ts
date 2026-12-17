import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { uuidOf, type ExamId } from '#lib/ids.ts';
import { answering, requireBearer, withContext } from '#lib/server/context.ts';
import { examSettings, requireExams } from '#lib/server/exams.ts';

/** The caller's settings for one exam (`ExamSettings` of @yukibana/config,
 *  contract 1 of docs/exams/design.md), what the IDE polls. Bearer only: the
 *  settings will carry a telemetry token, and a cookie must never yield one
 *  (design, "Registry model"). A 404 while exams are off, and for an exam
 *  the caller does not sit. Never cached: `serverTime` is now. */
export const GET: RequestHandler = async event =>
    withContext(async ctx => {
        requireExams(ctx);
        const claims = requireBearer(event);
        const exam = uuidOf<ExamId>(event.params.exam);
        if (exam === null) error(404, 'No such exam.');
        const settings = await answering('api/exams/settings', () => examSettings(ctx, claims, exam));
        return json(settings, { headers: { 'cache-control': 'private, no-store' } });
    });
