/** The collector: the telemetry server's management API (contract 2 of
 *  docs/exams/design.md, `ExamSessionApi` of @yukibana/telemetry-protocol),
 *  as the Worker reaches it.
 *
 *  One interface and one implementation, as the bucket has (`Bucket` in
 *  #lib/server/storage): HTTP to the collector `TELEMETRY_API_URL` names,
 *  with `TELEMETRY_API_KEY` as the bearer that names the registry's tenant
 *  there. `withContext` makes it from the configuration, and the
 *  integration suite gives a context an in-memory one instead
 *  (tests/integration/fake-collector.ts). The registry calls the collector;
 *  the collector never calls the registry. Which exam gets which session,
 *  and when, is #lib/server/proctoring's to decide; this module only
 *  carries the calls and checks the answers.
 */

import type { ExamSessionApi } from '@yukibana/telemetry-protocol';
import type { TelemetryConfig } from './env';

/** Why a call to the collector failed, in a sentence for an operator or a
 *  member of staff; never carries the API key. The subclasses are the
 *  answers a caller may act on. */
export class CollectorError extends Error {}
/** 401: the collector does not know the API key (or no tenant came with
 *  the call). The configuration is wrong; retrying changes nothing. */
export class CollectorUnauthorized extends CollectorError {}
/** 404: no such exam session for this tenant: deleted, expired, or never
 *  this tenant's (the collector answers the same for all three). */
export class CollectorNotFound extends CollectorError {}
/** 409: the exam session no longer accepts the change. After its end it
 *  accepts a title and nothing else. */
export class CollectorConflict extends CollectorError {}
/** Anything else: the collector could not be reached, answered too late,
 *  answered another status, or answered something that is not the
 *  contract. Retrying later may work. */
export class CollectorUnavailable extends CollectorError {}

/** The exam sessions of the registry's tenant on the collector. Every
 *  method throws one of the `CollectorError`s above and nothing else. */
export interface Collector {
    /** Creates the exam session for `request.externalId`, or answers the one
     *  already made for it: idempotent on the external id, so a retry after
     *  a failure that did reach the collector creates nothing more. */
    create(request: ExamSessionApi.CreateRequest): Promise<ExamSessionApi.CreateResponse>;
    /** Changes what `request` names of exam session `id` (the roster is
     *  replaced whole), and answers its status. `CollectorConflict` after
     *  its end for anything but the title. */
    edit(id: string, request: ExamSessionApi.EditRequest): Promise<ExamSessionApi.Status>;
    /** The state of exam session `id`, and how many of its students are connected. */
    status(id: string): Promise<ExamSessionApi.Status>;
    /** The archive of exam session `id` (a gzipped tar), once it is
     *  `archived`; `CollectorConflict` before. For phase 4 (R5): nothing calls it yet. */
    archive(id: string): Promise<Uint8Array>;
    /** Deletes exam session `id` and its journals; deleting one that is gone succeeds. */
    delete(id: string): Promise<void>;
}

/** How long the Worker waits for the collector before it gives up on a
 *  write, after which the Exam tab offers Retry. */
export const COLLECTOR_TIMEOUT_MS = 5_000;
/** How long it waits for a status: the Exam tab reads it as it loads, and a
 *  collector that hangs must not hold the page for long. */
export const STATUS_TIMEOUT_MS = 2_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isCount = isTime;
const STATES: ReadonlySet<unknown> = new Set<ExamSessionApi.State>(['scheduled', 'open', 'ended', 'archived']);

/** `body` as a `CreateResponse`, or a `CollectorUnavailable` naming what
 *  is wrong. The URLs must be absolute: the student endpoint ws: or wss:,
 *  the dashboard http: or https:, since the IDE and a browser open them as
 *  they are. */
export function createResponseOf(body: unknown): ExamSessionApi.CreateResponse {
    const wrong = (what: string) => new CollectorUnavailable(`collector: the answer to POST /api/v1/sessions has ${what}`);
    if (!isRecord(body)) throw wrong('no JSON object');
    const { id, websocketURL, dashboardURL, expiresAt } = body;
    if (typeof id !== 'string' || id === '' || id.includes('/')) throw wrong('no exam session id');
    const url = (v: unknown, protocols: readonly string[]): v is string => {
        if (typeof v !== 'string') return false;
        try {
            return protocols.includes(new URL(v).protocol);
        } catch {
            return false;
        }
    };
    if (!url(websocketURL, ['ws:', 'wss:'])) throw wrong('no ws: or wss: websocketURL');
    if (!url(dashboardURL, ['http:', 'https:'])) throw wrong('no http: or https: dashboardURL');
    if (!isTime(expiresAt)) throw wrong('no expiresAt');
    return { id, websocketURL, dashboardURL, expiresAt };
}

/** `body` as a `Status`, or a `CollectorUnavailable` naming what is wrong. */
export function sessionStatusOf(body: unknown, what: string): ExamSessionApi.Status {
    const wrong = (field: string) => new CollectorUnavailable(`collector: the answer to ${what} has ${field}`);
    if (!isRecord(body)) throw wrong('no JSON object');
    const { state, connected, expected, expiresAt, archive } = body;
    if (!STATES.has(state)) throw wrong('no known state');
    if (!isCount(connected) || !isCount(expected)) throw wrong('no connected and expected counts');
    if (!isTime(expiresAt)) throw wrong('no expiresAt');
    const status: ExamSessionApi.Status = { state: state as ExamSessionApi.State, connected, expected, expiresAt };
    if (isRecord(archive) && isCount(archive['size']) && typeof archive['sha256'] === 'string') status.archive = { size: archive['size'], sha256: archive['sha256'] };
    return status;
}

/** Returns the collector `cfg` names, reached with `fetchFn`. Making one
 *  sends nothing. Each call waits at most `timeoutMs`, and a status at most
 *  `STATUS_TIMEOUT_MS` when that is shorter. */
export function httpCollector(cfg: Pick<TelemetryConfig, 'apiUrl' | 'apiKey'>, fetchFn: typeof fetch = fetch, timeoutMs = COLLECTOR_TIMEOUT_MS): Collector {
    const send = async (method: string, path: string, body?: unknown, waitMs = timeoutMs): Promise<Response> => {
        const what = `${method} ${path}`;
        let res: Response;
        try {
            res = await fetchFn(`${cfg.apiUrl}${path}`, {
                method,
                headers: { authorization: `Bearer ${cfg.apiKey}`, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                signal: AbortSignal.timeout(waitMs),
            });
        } catch (e) {
            const why = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? `did not answer within ${waitMs} ms` : 'could not be reached';
            throw new CollectorUnavailable(`collector: ${what} ${why}`);
        }
        if (res.ok) return res;
        // The collector's own sentence when it gave one (`{ error }`), never more than a line of it.
        const said = await res
            .json()
            .then((b: unknown) => (isRecord(b) && typeof b['error'] === 'string' ? `: ${b['error'].slice(0, 200)}` : ''))
            .catch(() => '');
        const message = `collector: ${what} answered ${res.status}${said}`;
        if (res.status === 401) throw new CollectorUnauthorized(`${message} (is TELEMETRY_API_KEY one the collector knows?)`);
        if (res.status === 404) throw new CollectorNotFound(message);
        if (res.status === 409) throw new CollectorConflict(message);
        throw new CollectorUnavailable(message);
    };
    const json = async (res: Response, what: string): Promise<unknown> => {
        try {
            return await res.json();
        } catch {
            throw new CollectorUnavailable(`collector: the answer to ${what} is not JSON`);
        }
    };
    const session = (id: string) => `/api/v1/sessions/${encodeURIComponent(id)}`;
    return {
        async create(request) {
            return createResponseOf(await json(await send('POST', '/api/v1/sessions', request), 'POST /api/v1/sessions'));
        },
        async edit(id, request) {
            return sessionStatusOf(await json(await send('PATCH', session(id), request), `PATCH ${session(id)}`), `PATCH ${session(id)}`);
        },
        async status(id) {
            return sessionStatusOf(await json(await send('GET', session(id), undefined, Math.min(timeoutMs, STATUS_TIMEOUT_MS)), `GET ${session(id)}`), `GET ${session(id)}`);
        },
        async archive(id) {
            const res = await send('GET', `${session(id)}/archive`);
            return new Uint8Array(await res.arrayBuffer());
        },
        async delete(id) {
            try {
                await send('DELETE', session(id));
            } catch (e) {
                if (!(e instanceof CollectorNotFound)) throw e;
            }
        },
    };
}
