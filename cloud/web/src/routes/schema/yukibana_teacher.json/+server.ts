import type { RequestHandler } from './$types';
// @yukibana/config generates this file from the schema its parser checks with;
// the registry only publishes it, so the two share a document and no code.
// A dependency, so that a change to the schema deploys.
import teacher_schema from '@yukibana/config/yukibana_teacher.schema.json?raw';

/** The JSON Schema of the student's `yukibana.json`, at the URL its `$id` names,
 *  for an editor that a file's `$schema` points here. Anyone may fetch it, from
 *  any origin; it changes only with a deploy, so a day's caching is safe. */
export const GET: RequestHandler = () =>
    new Response(teacher_schema, {
        headers: {
            'content-type': 'application/schema+json',
            'access-control-allow-origin': '*',
            'cache-control': 'public, max-age=86400',
        },
    });
