import { test, expect } from 'vitest';
import { collectorStepOf, createRequestOf, editRequestOf, proctoringStateOf, sessionTimesOf, titleOnly, type ExamSnapshot } from '../src/lib/proctoring';
import { CollectorConflict, CollectorNotFound, CollectorUnauthorized, CollectorUnavailable, createResponseOf, httpCollector, sessionStatusOf } from '../src/lib/server/collector';

const at = (iso: string) => new Date(iso);
const ms = (iso: string) => Date.parse(iso);
const KEY = { kty: 'OKP', crv: 'Ed25519', x: 'PRbjeRP3a9qRVE4VeFouJd2sB351jgnRd3n9DYZkU9U', kid: 'k1', alg: 'EdDSA', use: 'sig' } as const;

const exam: ExamSnapshot = {
    revision: 7,
    title: 'Midterm',
    telemetry: true,
    readyAt: at('2027-01-14T10:00:00Z'),
    closedAt: null,
    sessionRef: null,
    start: at('2027-01-15T08:00:00Z'),
    closesAt: at('2027-01-15T10:05:00Z'),
    participants: [
        { userId: 'u-alice', name: 'Alice', start: at('2027-01-15T08:00:00Z'), deadline: at('2027-01-15T10:30:00Z'), closesAt: at('2027-01-15T10:35:00Z') },
        { userId: 'u-bob', name: 'bob', start: at('2027-01-15T07:30:00Z'), deadline: at('2027-01-15T09:30:00Z'), closesAt: at('2027-01-15T09:35:00Z') },
    ],
};

test("an exam session runs from the earliest participant's start to ten minutes after the latest one's close, or on the exam's own times without participants", () => {
    const rows: [string, Pick<ExamSnapshot, 'start' | 'closesAt' | 'participants'>, { startTime: number; endTime: number }][] = [
        ['shift and extra time', exam, { startTime: ms('2027-01-15T07:30:00Z'), endTime: ms('2027-01-15T10:45:00Z') }],
        ['nobody', { ...exam, participants: [] }, { startTime: ms('2027-01-15T08:00:00Z'), endTime: ms('2027-01-15T10:15:00Z') }],
    ];
    for (const [name, x, want] of rows) expect(sessionTimesOf(x), name).toEqual(want);
});

test("the collector is asked for a session named by the project's id, with every participant, their own deadline and close, and the public key", () => {
    expect(createRequestOf('p-1', exam, KEY)).toEqual({
        externalId: 'p-1',
        title: 'Midterm',
        students: [
            { id: 'u-alice', name: 'Alice', deadline: ms('2027-01-15T10:30:00Z'), closesAt: ms('2027-01-15T10:35:00Z') },
            { id: 'u-bob', name: 'bob', deadline: ms('2027-01-15T09:30:00Z'), closesAt: ms('2027-01-15T09:35:00Z') },
        ],
        publicKey: KEY,
        startTime: ms('2027-01-15T07:30:00Z'),
        endTime: ms('2027-01-15T10:45:00Z'),
    });
});

test('a change sends the whole exam again; a closed exam sends its title and an end now; after the end, the title alone', () => {
    const now = at('2027-01-15T09:00:00Z');
    expect(editRequestOf(exam, now)).toEqual({
        title: 'Midterm',
        students: createRequestOf('p', exam, KEY).students,
        startTime: ms('2027-01-15T07:30:00Z'),
        endTime: ms('2027-01-15T10:45:00Z'),
    });
    expect(editRequestOf({ ...exam, closedAt: now }, now)).toEqual({ title: 'Midterm', endTime: now.getTime() });
    expect(titleOnly(exam)).toEqual({ title: 'Midterm' });
});

test('the collector is told about an exam with telemetry once it is ready, and not about one closed before it had a session', () => {
    const rows: [Parameters<typeof collectorStepOf>[0], ReturnType<typeof collectorStepOf>][] = [
        [{ telemetry: false, readyAt: exam.readyAt, closedAt: null, sessionRef: null }, 'none'],
        [{ telemetry: true, readyAt: null, closedAt: null, sessionRef: null }, 'none'],
        [{ telemetry: true, readyAt: exam.readyAt, closedAt: null, sessionRef: null }, 'create'],
        [{ telemetry: true, readyAt: exam.readyAt, closedAt: at('2027-01-15T11:00:00Z'), sessionRef: null }, 'none'],
        [{ telemetry: true, readyAt: exam.readyAt, closedAt: null, sessionRef: 's' }, 'edit'],
        [{ telemetry: true, readyAt: exam.readyAt, closedAt: at('2027-01-15T11:00:00Z'), sessionRef: 's' }, 'edit'],
    ];
    for (const [x, want] of rows) expect(collectorStepOf(x), JSON.stringify(x)).toBe(want);
});

test('the Exam tab says proctoring is waiting, missing, behind or in step', () => {
    const base = { telemetry: true, readyAt: exam.readyAt, closedAt: null, hasSession: true, revision: 7, collectorRevision: 7 };
    const rows: [Parameters<typeof proctoringStateOf>[0], ReturnType<typeof proctoringStateOf>][] = [
        [{ ...base, telemetry: false }, null],
        [{ ...base, readyAt: null, hasSession: false, collectorRevision: null }, 'waiting'],
        [{ ...base, hasSession: false, collectorRevision: null }, 'missing'],
        [{ ...base, hasSession: false, closedAt: at('2027-01-15T11:00:00Z'), collectorRevision: null }, null],
        [{ ...base, collectorRevision: 6 }, 'behind'],
        [{ ...base, collectorRevision: null }, 'behind'],
        [base, 'in-step'],
    ];
    for (const [x, want] of rows) expect(proctoringStateOf(x), JSON.stringify(x)).toBe(want);
});

test("the collector's answers are checked before anything is stored or shown", () => {
    const good = { id: 's1', websocketURL: 'wss://c.example/ws/student/s1', dashboardURL: 'https://c.example/sessions/s1/', expiresAt: 1 };
    expect(createResponseOf(good)).toEqual(good);
    for (const bad of [
        null,
        [],
        { ...good, id: '' },
        { ...good, id: 'a/b' },
        { ...good, websocketURL: 'https://c.example/ws' },
        { ...good, dashboardURL: 'javascript:alert(1)' },
        { ...good, expiresAt: 'soon' },
    ])
        expect(() => createResponseOf(bad), JSON.stringify(bad)).toThrow(CollectorUnavailable);
    expect(sessionStatusOf({ state: 'open', connected: 3, expected: 30, expiresAt: 5 }, 'GET')).toEqual({ state: 'open', connected: 3, expected: 30, expiresAt: 5 });
    expect(sessionStatusOf({ state: 'archived', connected: 0, expected: 30, expiresAt: 5, archive: { size: 9, sha256: 'ab' } }, 'GET').archive).toEqual({ size: 9, sha256: 'ab' });
    expect(() => sessionStatusOf({ state: 'paused', connected: 0, expected: 0, expiresAt: 5 }, 'GET')).toThrow(/no known state/);
    expect(() => sessionStatusOf({ state: 'open', connected: -1, expected: 0, expiresAt: 5 }, 'GET')).toThrow(/counts/);
});

test("the HTTP collector sends the API key as a bearer, to the session's own path, and names the collector's refusals", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    let answer: () => Response = () => Response.json({ state: 'open', connected: 1, expected: 2, expiresAt: 5 });
    const fetchFn: typeof fetch = async (input, init) => {
        sent.push({ url: input instanceof Request ? input.url : input.toString(), init: init ?? {} });
        return answer();
    };
    const c = httpCollector({ apiUrl: 'https://c.example', apiKey: 'secret-key' }, fetchFn);
    expect(await c.edit('s/1', { title: 'T' })).toMatchObject({ state: 'open' });
    expect(sent[0]?.url).toBe('https://c.example/api/v1/sessions/s%2F1');
    expect(sent[0]?.init.method).toBe('PATCH');
    const headers = (sent[0]?.init.headers ?? {}) as Record<string, string>;
    expect(headers['authorization']).toBe('Bearer secret-key');
    expect(sent[0]?.init.body).toBe('{"title":"T"}');

    const rows: [number, new (m: string) => Error][] = [
        [401, CollectorUnauthorized],
        [404, CollectorNotFound],
        [409, CollectorConflict],
        [500, CollectorUnavailable],
        [502, CollectorUnavailable],
    ];
    for (const [status, kind] of rows) {
        answer = () => Response.json({ error: 'nope' }, { status });
        const refused = await c.status('s1').catch((e: unknown) => e);
        expect(refused, String(status)).toBeInstanceOf(kind);
        expect((refused as Error).message).toMatch(new RegExp(`answered ${status}: nope`));
        expect((refused as Error).message).not.toContain('secret-key');
    }
    answer = () => new Response(null, { status: 404 });
    await expect(c.delete('gone')).resolves.toBeUndefined();
    answer = () => new Response('not json', { status: 200 });
    await expect(c.status('s1')).rejects.toThrow(/not JSON/);

    const down = httpCollector({ apiUrl: 'https://c.example', apiKey: 'k' }, async () => Promise.reject(new TypeError('fetch failed')));
    await expect(down.status('s1')).rejects.toThrow(/could not be reached/);
    const slow = httpCollector(
        { apiUrl: 'https://c.example', apiKey: 'k' },
        (_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))),
        20,
    );
    await expect(slow.status('s1')).rejects.toThrow(/did not answer within 20 ms/);
});
