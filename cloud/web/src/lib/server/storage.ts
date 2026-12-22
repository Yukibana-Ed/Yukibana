/** Where bytes live.
 *
 *  One interface, one implementation: any bucket that speaks S3, which is
 *  R2 in production and MinIO on a laptop and in CI. The Worker talks to it
 *  with signed requests; a browser gets a presigned URL that expires. The
 *  database holds keys, never URLs, so changing provider is a change to
 *  three variables.
 */

import { AwsClient } from 'aws4fetch';
import type { ObjectKey } from '#lib/ids.ts';
import { Misconfigured } from './db';
import type { S3Config } from './env';

/** The objects of one bucket, by key, as the Worker reaches them. Every method throws `Misconfigured` when the
 *  bucket's credentials are visibly wrong (`credentialProblem`), and an `Error` whose message says what the bucket
 *  answered when it refuses; a missing object is not a refusal. Callers decide who may touch which key: the bucket
 *  checks nothing but the credentials. */
export interface Bucket {
    /** Stores `body` under `key` as `contentType`, replacing what was there. */
    put(key: ObjectKey, body: Uint8Array, contentType: string): Promise<void>;
    /** Returns the object's size in bytes, or null when there is no such object. */
    head(key: ObjectKey): Promise<{ readonly size: number } | null>;
    /** Returns the object's bytes, or null when there is no such object. */
    get(key: ObjectKey): Promise<Uint8Array | null>;
    /** Returns the object's bytes as a stream, and its size, or null when there is no such object. For a Worker
     *  that passes an object on without reading it: piping a body costs a Worker next to no CPU, where `get`
     *  copies it into memory first. */
    open(key: ObjectKey): Promise<{ readonly body: ReadableStream<Uint8Array>; readonly size: number } | null>;
    /** Returns a URL that fetches the object for `ttlSeconds`, then stops working, and that the browser saves as
     *  `filename`. Signed here, without asking the bucket, so it is returned whether or not the object exists. The
     *  URL is a bearer token: it outlives the permission that minted it, which is why it is short. */
    presignGet(key: ObjectKey, ttlSeconds: number, filename: string): Promise<URL>;
    /** Removes the object under `key`; removing one that is not there succeeds. */
    delete(key: ObjectKey): Promise<void>;
}

/** What is wrong with credentials for R2, in a sentence an operator can act
 *  on, or null when nothing visibly is (or the bucket is not R2: MinIO's and
 *  RustFS's keys have no fixed shape).
 *
 *  R2's "Create API token" page shows three values one under another: the
 *  token value, the Access Key ID and the Secret Access Key. Only the last
 *  two are S3 credentials. The first, pasted as S3_ACCESS_KEY_ID, made every
 *  upload fail with R2's own "Credential access key has length 53, should be
 *  32" in raw XML (2026-10), after everything else had worked; so the
 *  shapes are checked before a request is signed with them. */
export function credentialProblem(cfg: Pick<S3Config, 'endpoint' | 'accessKeyId' | 'secretAccessKey'>): string | null {
    let host: string;
    try {
        host = new URL(cfg.endpoint).hostname;
    } catch {
        return `S3_ENDPOINT is not a URL: ${cfg.endpoint}`;
    }
    if (!host.endsWith('.r2.cloudflarestorage.com')) return null;
    if (!/^[0-9a-f]{32}$/.test(cfg.accessKeyId)) {
        return (
            `S3_ACCESS_KEY_ID is ${cfg.accessKeyId.length} characters, and an R2 Access Key ID is 32 hexadecimal ones. ` +
            'R2 → Manage API tokens shows three values when a token is made: this is probably the first, the token value. ' +
            'Set the Access Key ID instead (pnpm --filter @yukibana/cloud-web exec wrangler secret put S3_ACCESS_KEY_ID).'
        );
    }
    if (!/^[0-9a-f]{64}$/.test(cfg.secretAccessKey)) {
        return (
            `S3_SECRET_ACCESS_KEY is ${cfg.secretAccessKey.length} characters, and an R2 Secret Access Key is 64 hexadecimal ones. ` +
            'Set the Secret Access Key from the page that made the token (pnpm --filter @yukibana/cloud-web exec wrangler secret put S3_SECRET_ACCESS_KEY).'
        );
    }
    return null;
}

/** An S3 error response as one line: its `<Code>` and `<Message>` when the
 *  body is the usual XML, the status alone otherwise. A person sees this in a
 *  toast, so the XML itself is not passed on. */
export function s3Failure(what: string, status: number, body: string): string {
    const field = (name: string): string | null => body.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1] ?? null;
    const code = field('Code');
    const message = field('Message');
    const said = [code, message].filter(x => x !== null && x !== '').join(': ');
    return `storage: ${what} answered ${status}${said === '' ? '' : ` (${said})`}`;
}

/** `url` with every `+` in its query written `%20`. URLSearchParams writes a
 *  space as `+`, but SigV4 signs it as `%20`, so the bucket must read `+` as
 *  a space for the signature to match: RustFS 1.0.7 did, 1.1.0 reads a
 *  literal plus and answered 403 to every presigned download (whose
 *  `attachment; filename=…` has a space). `%20` reads as a space under both
 *  readings. A literal `+` is already `%2B` there, and the path holds none
 *  (`objectUrl` encodes its segments), so nothing else changes. */
export function spacesAsPercent20(url: string): string {
    const at = url.indexOf('?');
    return at < 0 ? url : url.slice(0, at) + url.slice(at).replaceAll('+', '%20');
}

function bufferOf(bytes: Uint8Array): ArrayBuffer {
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Returns the bucket `cfg` names, over S3 with signed requests sent by `fetchFn`: R2 in production, RustFS or MinIO
 *  locally. Making one sends nothing; credentials are checked on first use, so a request that never touches the
 *  bucket never fails for it. */
export function s3Bucket(cfg: S3Config, fetchFn: typeof fetch = fetch): Bucket {
    const client = new AwsClient({
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
        service: 's3',
        region: cfg.region,
    });
    // Path-style addressing: works for R2, MinIO and AWS alike, and needs no DNS.
    const objectUrl = (base: string, key: ObjectKey): string => `${base.replace(/\/+$/, '')}/${cfg.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;

    // Checked when the bucket is used rather than when it is made, so a bad
    // key fails uploads and downloads with the sentence above, and nothing
    // else: every request builds a bucket, most never touch it.
    const problem = credentialProblem(cfg);
    const send = async (url: string, init: RequestInit): Promise<Response> => {
        if (problem !== null) throw new Misconfigured(problem);
        const signed = await client.sign(url, init);
        return fetchFn(signed);
    };

    return {
        async put(key, body, contentType) {
            const res = await send(objectUrl(cfg.endpoint, key), {
                method: 'PUT',
                body: bufferOf(body),
                headers: { 'content-type': contentType, 'content-length': String(body.byteLength) },
            });
            if (!res.ok) throw new Error(s3Failure(`PUT ${key}`, res.status, await res.text()));
        },
        async head(key) {
            const res = await send(objectUrl(cfg.endpoint, key), { method: 'HEAD' });
            if (res.status === 404) return null;
            if (!res.ok) throw new Error(`storage: HEAD ${key} answered ${res.status}`);
            return { size: Number(res.headers.get('content-length') ?? '0') };
        },
        async get(key) {
            const res = await send(objectUrl(cfg.endpoint, key), { method: 'GET' });
            if (res.status === 404) return null;
            if (!res.ok) throw new Error(s3Failure(`GET ${key}`, res.status, await res.text()));
            return new Uint8Array(await res.arrayBuffer());
        },
        async open(key) {
            const res = await send(objectUrl(cfg.endpoint, key), { method: 'GET' });
            if (res.status === 404) return null;
            if (!res.ok || res.body === null) throw new Error(s3Failure(`GET ${key}`, res.status, await res.text()));
            return { body: res.body, size: Number(res.headers.get('content-length') ?? '0') };
        },
        async presignGet(key, ttlSeconds, filename) {
            const url = new URL(objectUrl(cfg.publicEndpoint, key));
            url.searchParams.set('X-Amz-Expires', String(ttlSeconds));
            url.searchParams.set('response-content-disposition', `attachment; filename="${filename.replace(/["\\\r\n]/g, '_')}"`);
            if (problem !== null) throw new Misconfigured(problem);
            const signed = await client.sign(url.toString(), { method: 'GET', aws: { signQuery: true } });
            return new URL(spacesAsPercent20(signed.url));
        },
        async delete(key) {
            const res = await send(objectUrl(cfg.endpoint, key), { method: 'DELETE' });
            if (!res.ok && res.status !== 404) throw new Error(s3Failure(`DELETE ${key}`, res.status, await res.text()));
        },
    };
}
