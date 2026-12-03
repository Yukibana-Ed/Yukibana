import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { answering, withContext } from '#lib/server/context.ts';
import { purgeArchived } from '#lib/server/projects.ts';

/** POST: deletes every project archived more than thirty days ago, with its objects (`purgeArchived`), and answers
 *  `{ objects, orphaned }`. The Worker's daily schedule sends it (scripts/scheduled-worker.mts).
 *
 *  It needs no session, and that is deliberate, not an oversight of the bearer rule (cloud/CLAUDE.md): it takes no
 *  input and acts for nobody, and it deletes only what is due anyway, so whoever sends it early changes nothing that
 *  would not have changed at the next scheduled run. The forgery check still applies: a browser page elsewhere cannot
 *  send it; the schedule sends it as a form from this site's own origin. */
export const POST: RequestHandler = async () => json(await withContext(ctx => answering('api/purge', () => purgeArchived(ctx))));
