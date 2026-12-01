import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { requireClaims } from '#lib/server/context.ts';
import { workerConfig } from '#lib/server/worker.ts';
import { accessFor, githubFor, linkableByName } from '#lib/server/github-link.ts';
import { GITHUB_COOKIE, openToken } from '#lib/server/github-cookie.ts';
import { GitHubError } from '#lib/server/github.ts';
import { report } from '#lib/report.ts';
import type { GitHubAccess } from '#lib/github/types.ts';

/** What the signed-in person's GitHub connection in this browser can see,
 *  for the New project page and the project page, which ask again whenever
 *  the person comes back to them (#lib/github/access.svelte.ts).
 *
 *  Without `name`: `GitHubAccess`, `{ connected: false }` when this browser
 *  holds no connection sealed for this person (GitHub is then not asked),
 *  else the accounts the App is on and the repositories they may link
 *  (`accessFor`). With `name=owner/name`: `{ connected, repository }`, the
 *  repository if they may link it now, else null (`linkableByName`), for
 *  waiting on one being created on GitHub.
 *
 *  A read: no cookie is set or deleted (a cookie sealed for somebody else
 *  is only ignored). Another page of the same site may make the browser ask
 *  it, and spends at most some of the person's GitHub rate limit, as the
 *  project page's own load did; it cannot read the answer. `no-store`, so
 *  nothing about the person's GitHub stays in a cache. 404 where the GitHub
 *  App is not configured. */
export const GET: RequestHandler = async event => {
    const claims = requireClaims(event);
    const app = workerConfig().github;
    if (app === null) error(404, 'This registry does not link projects to GitHub.');
    const headers = { 'cache-control': 'no-store' };
    const { github, key } = await githubFor(app);
    const token = await openToken(event.cookies.get(GITHUB_COOKIE), claims.sub, key, new Date());
    const name = event.url.searchParams.get('name');
    if (name !== null) {
        if (token === null) return json({ connected: false, repository: null }, { headers });
        try {
            return json({ connected: true, repository: await linkableByName(github, token, name) }, { headers });
        } catch (e) {
            if (!(e instanceof GitHubError)) throw e;
            report('github', e.message);
            return json({ connected: true, repository: null }, { headers });
        }
    }
    const body: GitHubAccess = token === null ? { connected: false } : { connected: true, ...(await accessFor(github, token)) };
    return json(body, { headers });
};
