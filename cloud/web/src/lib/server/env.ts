/** The Worker's configuration, read and checked each time it is asked for
 *  (`workerConfig` in #lib/server/worker; cheap, and nothing caches it).
 *
 *  The Worker's env is whatever wrangler.jsonc, `wrangler secret` and .dev.vars
 *  put there, untyped. This is the one place that looks at it. A value that
 *  is missing fails here with its name, so "S3_SECRET_ACCESS_KEY is not set"
 *  is the error, not a signature the bucket refuses.
 */

import { report } from '#lib/report.ts';

/** Where the bucket is and how to sign for it: R2 in production, RustFS
 *  locally (see `s3Bucket` in #lib/server/storage). */
export interface S3Config {
    /** Where the Worker talks to the bucket. */
    readonly endpoint: string;
    /** Where a browser talks to it, for presigned URLs. The same as `endpoint`
     *  in production; in a devcontainer the two are different machines. */
    readonly publicEndpoint: string;
    /** The bucket's name. */
    readonly bucket: string;
    /** The region to sign for (`auto` for R2). */
    readonly region: string;
    /** The access key's id. */
    readonly accessKeyId: string;
    /** The access key's secret. A secret: never logged or answered with. */
    readonly secretAccessKey: string;
}

/** The GitHub App a teacher connects through to link a project to a
 *  repository (docs/cloud/github.md, Stage 3). Everything is done with the
 *  person's own user-to-server token, so the App needs no private key: only
 *  its OAuth client, to trade a code for that token, and its slug, for the
 *  installation page. */
export interface GitHubConfig {
    /** The App's OAuth client id (`GITHUB_APP_CLIENT_ID`), sent to GitHub's
     *  authorize page and with the code exchange. Not a secret. */
    readonly clientId: string;
    /** The App's OAuth client secret (`GITHUB_APP_CLIENT_SECRET`): the code
     *  exchange and the token revocation authenticate with it, and the
     *  GitHub cookies' key is derived from it (#lib/server/github-cookie), so
     *  rotating it invalidates at most fifteen minutes of cookies. A secret:
     *  never logged or answered with. */
    readonly clientSecret: string;
    /** The App's slug (`GITHUB_APP_SLUG`), the last segment of
     *  `https://github.com/apps/<slug>`, where it is installed. */
    readonly slug: string;
}

/** The Ed25519 private key the registry signs exam tokens with
 *  (`EXAM_SIGNING_KEY`, design contract 3), as a JWK: `kty` OKP, `crv`
 *  Ed25519, the private part `d`, the public part `x`, and a `kid` that the
 *  tokens name in their header. Only these fields are kept. A secret: `d`
 *  is never logged, answered with or sent anywhere; #lib/server/exam-token
 *  derives the public half the collector gets. */
export interface ExamSigningKey {
    readonly kty: 'OKP';
    readonly crv: 'Ed25519';
    /** The private key, base64url (RFC 8037). */
    readonly d: string;
    /** The public key, base64url (RFC 8037). */
    readonly x: string;
    /** The key's id: lets the registry rotate keys between exams, since each
     *  exam session keeps the public key it was created with. */
    readonly kid: string;
}

/** The collector (the telemetry server, docs/exams/design.md) and the key
 *  the registry signs exam tokens with: proctoring. All of it or none. */
export interface TelemetryConfig {
    /** The collector's address (`TELEMETRY_API_URL`), under which its
     *  management API answers at `/api/v1/sessions`. No trailing slash. */
    readonly apiUrl: string;
    /** The registry's API key on the collector (`TELEMETRY_API_KEY`), sent
     *  as `Authorization: Bearer`; it names the registry's tenant there. A
     *  secret. */
    readonly apiKey: string;
    /** The key exam tokens are signed with (`EXAM_SIGNING_KEY`). */
    readonly signingKey: ExamSigningKey;
}

/** Everything the Worker is configured with.
 *
 *  Invariant: made by `configOf`, so every string is non-empty and both
 *  byte limits are positive whole numbers. */
export interface Config {
    /** The Postgres connection string: Hyperdrive's when it is bound, else
     *  `DATABASE_URL`. It must connect as `yukibana_app`, and nothing here
     *  checks that. Only `asPublisher` (publishing with a project token)
     *  notices a wrong role, by throwing `Misconfigured`: `asUser` does not,
     *  because `postgres`, the role of the string Supabase's dashboard
     *  offers, is a member of `authenticated`, so on it every page works
     *  with the policies off for the tables it owns. A secret. */
    readonly databaseUrl: string;
    /** The Supabase project's address, where Auth is (`PUBLIC_SUPABASE_URL`). */
    readonly supabaseUrl: string;
    /** Supabase's publishable key, which the Auth client sends. Not a secret. */
    readonly supabasePublishableKey: string;
    /** The id of the registry's client on Supabase Auth's OAuth 2.1 server,
     *  through which a terminal or an IDE logs in by way of the website
     *  (`/auth/connect`, see #lib/connect). Not a secret: the client is
     *  public, and PKCE is what protects its codes. Null where none is
     *  registered: the CLI then falls back to logging in with GitHub
     *  directly, as before. */
    readonly oauthClientId: string | null;
    /** The site's canonical address, which must be Auth's `site_url`: the
     *  IDE login works only there (see #lib/connect), so `/auth/connect`
     *  moves to it and `/api/auth/config` tells the CLI. Null where the site
     *  is wherever it was asked (development). */
    readonly siteUrl: string | null;
    /** The bucket. */
    readonly s3: S3Config;
    /** The GitHub App, or null where none is configured: then linking a
     *  project to a repository is off, its routes and actions answer 404,
     *  and the project page says nothing about GitHub. Publishing from a
     *  repository already linked (`/api/ci/projects` and the CI branch of
     *  the releases route) does not need it and works either way. */
    readonly github: GitHubConfig | null;
    /** The largest submission body the API accepts, in bytes, whatever the project says. */
    readonly submissionMaxBytes: number;
    /** The largest archive a release may carry, in bytes, each. Keeping two
     *  of them (and the form around them) under the platform's request body
     *  limit is the operator's job and is not checked here; when it is set
     *  too high, a release near the limit is refused by the platform before
     *  the Worker sees the request, so the 413 this value exists to give is
     *  never given. */
    readonly releaseMaxBytes: number;
    /** Whether exams are on (`EXAMS_ENABLED`). Off, every exam route
     *  answers 404, a project says nothing of its exams, and no exam UI
     *  shows, whatever the database holds: exams stay hidden until an IDE
     *  release supports them (docs/exams/plan.md, "Transition rules"). The
     *  database follows exams either way, so the starter and submission
     *  routes do too: turning this off hides exams, it does not stop one. */
    readonly examsEnabled: boolean;
    /** Proctoring: the collector and the signing key, or null where they
     *  are not configured. Then proctoring shows nowhere: no telemetry
     *  option when a project is made an exam, no proctoring status on the
     *  Exam tab, and `telemetry` always null in the exam settings, whatever
     *  an exam row says. Exams themselves work either way (design: Yukibana
     *  works fully without the collector). */
    readonly telemetry: TelemetryConfig | null;
}

function text(env: Record<string, unknown>, name: string): string {
    const v = env[name];
    if (typeof v !== 'string' || v === '') throw new Error(`${name} is not set`);
    return v;
}

/** An optional value: unset and empty are both null. */
function optional(env: Record<string, unknown>, name: string): string | null {
    const v = env[name];
    return typeof v === 'string' && v !== '' ? v : null;
}

/** A byte limit: a positive whole number written in decimal digits, and
 *  nothing else. `parseInt` alone read "32MB" as 32 and "" as NaN, and a
 *  NaN limit refuses nothing: every comparison with it is false. */
function bytes(env: Record<string, unknown>, name: string): number {
    const v = text(env, name);
    const n = /^[0-9]+$/.test(v) ? Number(v) : Number.NaN;
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${name} is not a positive whole number of bytes ("${v}")`);
    return n;
}

/** The GitHub App, all of it or none. All three of its values unset is
 *  null: the feature is off, and that is not a mistake. Some set and some
 *  not is a mistake, and is reported naming what is missing, so an operator
 *  does not wonder why the Connect button never appears; the feature is then
 *  off too. It used to throw, which took the whole site down with it: the
 *  client id and slug are vars in wrangler.jsonc, so every checkout's dev
 *  server has them, and only those who set the secret have all three. */
function github(env: Record<string, unknown>): GitHubConfig | null {
    const clientId = optional(env, 'GITHUB_APP_CLIENT_ID');
    const clientSecret = optional(env, 'GITHUB_APP_CLIENT_SECRET');
    const slug = optional(env, 'GITHUB_APP_SLUG');
    if (clientId === null && clientSecret === null && slug === null) return null;
    if (clientId === null || clientSecret === null || slug === null) {
        const missing = Object.entries({ GITHUB_APP_CLIENT_ID: clientId, GITHUB_APP_CLIENT_SECRET: clientSecret, GITHUB_APP_SLUG: slug })
            .filter(([, v]) => v === null)
            .map(([n]) => n)
            .join(' and ');
        report(
            'config',
            `${missing} is not set, so linking to GitHub is off: the GitHub App needs GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET and GITHUB_APP_SLUG, or none of them`,
        );
        return null;
    }
    return { clientId, clientSecret, slug };
}

/** The signing key in `raw`, a JWK as JSON text, or why not in a sentence
 *  that never quotes the key (it is a secret). */
export function signingKeyOf(raw: string): ExamSigningKey | string {
    let jwk: unknown;
    try {
        jwk = JSON.parse(raw);
    } catch {
        return 'EXAM_SIGNING_KEY is not JSON';
    }
    if (typeof jwk !== 'object' || jwk === null) return 'EXAM_SIGNING_KEY is not a JWK object';
    const field = (name: string): unknown => (jwk as Record<string, unknown>)[name];
    const b64url = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
    if (field('kty') !== 'OKP' || field('crv') !== 'Ed25519') return 'EXAM_SIGNING_KEY is not an Ed25519 key (kty "OKP", crv "Ed25519")';
    if (!b64url(field('d'))) return 'EXAM_SIGNING_KEY has no private part (d): it must be the private key, not the public one';
    if (!b64url(field('x'))) return 'EXAM_SIGNING_KEY has no public part (x)';
    const kid = field('kid');
    if (typeof kid !== 'string' || kid === '') return 'EXAM_SIGNING_KEY has no kid';
    return { kty: 'OKP', crv: 'Ed25519', d: field('d') as string, x: field('x') as string, kid };
}

/** Proctoring, all of it or none, as `github` is: all three values unset is
 *  null and no mistake; some set and some not, or a signing key that is not
 *  an Ed25519 private JWK with a kid, is reported naming what is wrong (never
 *  the key itself) and null too, so a mistake turns proctoring off rather
 *  than taking the site down. */
function telemetry(env: Record<string, unknown>): TelemetryConfig | null {
    const apiUrl = optional(env, 'TELEMETRY_API_URL');
    const apiKey = optional(env, 'TELEMETRY_API_KEY');
    const rawKey = optional(env, 'EXAM_SIGNING_KEY');
    if (apiUrl === null && apiKey === null && rawKey === null) return null;
    if (apiUrl === null || apiKey === null || rawKey === null) {
        const missing = Object.entries({ TELEMETRY_API_URL: apiUrl, TELEMETRY_API_KEY: apiKey, EXAM_SIGNING_KEY: rawKey })
            .filter(([, v]) => v === null)
            .map(([n]) => n)
            .join(' and ');
        report('config', `${missing} is not set, so proctoring is off: it needs TELEMETRY_API_URL, TELEMETRY_API_KEY and EXAM_SIGNING_KEY, or none of them`);
        return null;
    }
    const signingKey = signingKeyOf(rawKey);
    if (typeof signingKey === 'string') {
        report('config', `${signingKey}, so proctoring is off (docs/cloud/deploy.md says how to make one)`);
        return null;
    }
    return { apiUrl: apiUrl.replace(/\/+$/, ''), apiKey, signingKey };
}

/** A switch: `true` or `1` is on; unset, empty, `false` or `0` is off.
 *  Anything else is a mistake, reported naming the value, and off, so a
 *  typo never turns a feature on, nor takes the site down. */
function flag(env: Record<string, unknown>, name: string): boolean {
    const v = env[name];
    if (v === undefined || v === '' || v === false || v === 'false' || v === '0') return false;
    if (v === true || v === 'true' || v === '1') return true;
    report('config', `${name} is ${JSON.stringify(v)}, which is neither true nor false, so it is off`);
    return false;
}

/** Returns the configuration in `env`.
 *
 *  - Requires: every value `Config` does not make optional is set and
 *    non-empty, and the two byte limits are positive whole numbers; throws
 *    an Error naming the first that is not (`S3_BUCKET is not set`). Set
 *    but empty is unset. `S3_PUBLIC_ENDPOINT` unset is `S3_ENDPOINT`;
 *    `SUPABASE_OAUTH_CLIENT_ID` and `SITE_URL` unset are null;
 *    `EXAMS_ENABLED` unset is off (see `flag`). The GitHub
 *    App's three values are all set, or `github` is null (reported when only
 *    some are set); likewise proctoring's three, `TELEMETRY_API_URL`,
 *    `TELEMETRY_API_KEY` and `EXAM_SIGNING_KEY`, or `telemetry` is null
 *    (reported when only some are set, or the key is not an Ed25519 private
 *    JWK with a `kid`). Values are
 *    not checked beyond that: an address that is not one fails where it is
 *    used. */
export function configOf(env: Cloudflare.Env): Config {
    const databaseUrl = env.HYPERDRIVE?.connectionString ?? text(env, 'DATABASE_URL');
    return {
        databaseUrl,
        supabaseUrl: text(env, 'PUBLIC_SUPABASE_URL'),
        supabasePublishableKey: text(env, 'SUPABASE_PUBLISHABLE_KEY'),
        oauthClientId: optional(env, 'SUPABASE_OAUTH_CLIENT_ID'),
        siteUrl: optional(env, 'SITE_URL'),
        s3: {
            endpoint: text(env, 'S3_ENDPOINT'),
            publicEndpoint: typeof env['S3_PUBLIC_ENDPOINT'] === 'string' && env['S3_PUBLIC_ENDPOINT'] !== '' ? env['S3_PUBLIC_ENDPOINT'] : text(env, 'S3_ENDPOINT'),
            bucket: text(env, 'S3_BUCKET'),
            region: text(env, 'S3_REGION'),
            accessKeyId: text(env, 'S3_ACCESS_KEY_ID'),
            secretAccessKey: text(env, 'S3_SECRET_ACCESS_KEY'),
        },
        github: github(env),
        submissionMaxBytes: bytes(env, 'SUBMISSION_MAX_BYTES'),
        releaseMaxBytes: bytes(env, 'RELEASE_MAX_BYTES'),
        examsEnabled: flag(env, 'EXAMS_ENABLED'),
        telemetry: telemetry(env),
    };
}
