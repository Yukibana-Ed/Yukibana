// Gives the built Worker a `scheduled` handler, after `vite build`.
//
// The Cloudflare adapter writes a Worker with a `fetch` handler and nothing else, at wrangler.jsonc's `main`, and
// offers no way to add another: a cron trigger (wrangler.jsonc `triggers`) on that Worker fails every run with "no
// scheduled handler". So this moves the adapter's Worker aside, to `_sveltekit.js` beside it, and writes in its
// place a Worker whose `fetch` is the adapter's and whose `scheduled` sends the app the request a schedule stands
// for: today the one daily purge of archived projects (`POST /api/purge`). The work stays in the app, as routes, where
// the integration suite drives it; this file only knocks on the door.
//
// The request is a form from this site's own origin (`SITE_URL`), which is what the forgery check
// (#lib/server/forgery) asks of a write without a bearer, and the address the adapter learns its origin from when a
// schedule is the first thing an isolate serves. A failed purge throws, so the run shows as failed in Cloudflare's
// cron log, with the app's answer.
//
// Run twice, it changes nothing the second time. `_sveltekit.js` is added to `.assetsignore`, as the adapter does for
// `_worker.js`, so the Worker's code is never served as a static asset.

import { existsSync, readFileSync, renameSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', '.svelte-kit', 'cloudflare');
const worker = join(out, '_worker.js');
const app = join(out, '_sveltekit.js');
const MARK = '// scheduled-worker.mts';

if (!existsSync(worker)) throw new Error(`${worker} is missing: run \`vite build\` first`);
if (!readFileSync(worker, 'utf8').startsWith(MARK)) {
    renameSync(worker, app);
    writeFileSync(
        worker,
        `${MARK}: the adapter's Worker (./_sveltekit.js) with a scheduled handler. See cloud/web/scripts/scheduled-worker.mts.
import app from './_sveltekit.js';

/** Each schedule in wrangler.jsonc's \`triggers.crons\`, as the request it sends the app. */
const SCHEDULES = { '17 3 * * *': '/api/purge' };

export default {
    fetch: (request, env, ctx) => app.fetch(request, env, ctx),
    async scheduled(controller, env, ctx) {
        const path = SCHEDULES[controller.cron];
        if (path === undefined) throw new Error(\`no request for the schedule "\${controller.cron}"\`);
        const url = new URL(path, env.SITE_URL);
        const response = await app.fetch(
            new Request(url, { method: 'POST', headers: { origin: url.origin, 'content-type': 'application/x-www-form-urlencoded' }, body: '' }),
            env,
            ctx,
        );
        const said = await response.text();
        if (!response.ok) throw new Error(\`\${path} answered \${response.status}: \${said}\`);
        console.log(\`\${path}: \${said}\`);
    },
};
`,
    );
}
const ignore = join(out, '.assetsignore');
const ignored = existsSync(ignore) ? readFileSync(ignore, 'utf8') : '';
if (!/^_sveltekit\.js$/m.test(ignored)) appendFileSync(ignore, '\n_sveltekit.js\n');
