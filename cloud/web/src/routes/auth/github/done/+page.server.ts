import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { workerConfig } from '#lib/server/worker.ts';

/** Where the window GitHub was opened in ends: after Connect GitHub, or
 *  after "Add repositories" (a return with no connection in flight). Reads
 *  nothing; the page tells the pages of this site open in this browser that
 *  GitHub changed, and closes. A 404 where the GitHub App is not
 *  configured. */
export const load: PageServerLoad = () => {
    if (workerConfig().github === null) error(404, 'This registry does not link projects to GitHub.');
    return {};
};
