import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireClaims } from '#lib/server/context.ts';
import { siteOrigin, nonce } from '#lib/server/connect.ts';
import { workerConfig } from '#lib/server/worker.ts';
import { authorizeUrlOf, githubFor } from '#lib/server/github-link.ts';
import { GITHUB_STATE_COOKIE, GITHUB_STATE_COOKIE_OPTIONS, sealState } from '#lib/server/github-cookie.ts';

/** Connect GitHub: seals a connection in flight into the state cookie (a
 *  fresh random state and the person's `sub`, for ten minutes) and
 *  redirects (303) to GitHub's authorize page, which comes back to
 *  `/auth/github/return`. The pages post here into a window of their own,
 *  so that whatever was typed on them stays; the window ends on
 *  `/auth/github/done`. Somebody who authorised the App before is not asked
 *  again: GitHub answers at once.
 *
 *  Asks nobody and decides nothing: what may be linked is decided when
 *  linking. A POST like every cookie write, so `forgery` lets only this
 *  site's own forms start one. 404 where the GitHub App is not configured. */
export const POST: RequestHandler = async event => {
    const claims = requireClaims(event);
    const app = workerConfig().github;
    if (app === null) error(404, 'This registry does not link projects to GitHub.');
    const state = nonce();
    const { key } = await githubFor(app);
    event.cookies.set(GITHUB_STATE_COOKIE, await sealState({ state, sub: claims.sub }, key, new Date()), GITHUB_STATE_COOKIE_OPTIONS);
    redirect(303, authorizeUrlOf(app.clientId, siteOrigin(workerConfig().siteUrl, event.url), state).toString(), { external: ['https://github.com'] });
};
