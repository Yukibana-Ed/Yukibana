import { test, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
import { importJWK, jwtVerify } from 'jose';
import { examSettingsSchema } from '@yukibana/config/exam';
import { asUser, connect } from '../../src/lib/server/db.js';
import { s3Bucket } from '../../src/lib/server/storage.js';
import { publishRelease } from '../../src/lib/server/releases.js';
import { closeExam, createExam, examSettings, markReady, removeParticipant, setExamTelemetry, setParticipant, shiftExam, staffExam } from '../../src/lib/server/exams.js';
import { dashboardLaunch, syncCollector } from '../../src/lib/server/proctoring.js';
import { publicKeyOf } from '../../src/lib/server/exam-token.js';
import { signingKeyOf, type Config, type ExamSigningKey } from '../../src/lib/server/env.js';
import { proctoringStateOf, SESSION_END_MARGIN_MS } from '../../src/lib/proctoring.js';
import { trustId, type ProjectId } from '../../src/lib/ids.js';
import type { Context } from '../../src/lib/server/context.js';
import type { ExamSessionApi } from '@yukibana/telemetry-protocol';
import { fakeCollector, type Call } from './fake-collector.js';
import { ALICE, ASSISTANT, BOB, TEACHER, claimsOf, config, uid } from './env.js';

// An exam with proctoring, against a fake collector (fake-collector.ts): marked ready while the collector is down, then
// retried; changed, with one PATCH each carrying the whole roster; a participant removed; a participant's settings with
// their token; the dashboard opened by staff and refused to a student; closed, which ends the session. Each action of
// the project page does what the tests do: its write, then `syncCollector`.

function newKey(kid: string): ExamSigningKey {
    const key = signingKeyOf(JSON.stringify({ ...generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' }), kid }));
    if (typeof key === 'string') throw new Error(key);
    return key;
}

const ISSUER = 'http://127.0.0.1:5173';
const MINUTE = 60_000;
const key = newKey('integration');
const sql = await connect(config.databaseUrl);
const collector = fakeCollector();
const proctored: Config = { ...config, telemetry: { apiUrl: 'http://collector.test', apiKey: 'tenant-key', signingKey: key } };
const ctx: Context = { config: proctored, sql, bucket: s3Bucket(config.s3), collector };
const archive = new Uint8Array(readFileSync(createRequire(import.meta.url).resolve('@yukibana/fixtures/repo.tar.gz')));
const verifier = await importJWK({ ...publicKeyOf(key) }, 'EdDSA');

let project: ProjectId;
let start: Date;
let deadline: Date;

const sessionOf = async (p: ProjectId): Promise<string | null> => (await asUser(sql, claimsOf(TEACHER), tx => staffExam(tx, p)))?.session_ref ?? null;
const edits = (): Extract<Call, { method: 'edit' }>[] => collector.calls.filter((c): c is Extract<Call, { method: 'edit' }> => c.method === 'edit');
const creates = () => collector.calls.filter(c => c.method === 'create');
const stateOf = async (p: ProjectId) => {
    const x = await asUser(sql, claimsOf(TEACHER), tx => staffExam(tx, p));
    if (x === null) throw new Error('no exam');
    return proctoringStateOf({
        telemetry: x.telemetry,
        readyAt: x.ready_at,
        closedAt: x.closed_at,
        hasSession: x.has_session,
        revision: x.revision,
        collectorRevision: x.collector_revision,
    });
};

beforeAll(async () => {
    const slug = `proctored-${Date.now().toString(36)}`;
    project = await asUser(sql, claimsOf(TEACHER), async tx => {
        const [row] = await tx<{ project_id: string }[]>`
      insert into project (edition_id, slug, title, kind)
      select edition_id, ${slug}, 'Proctored', 'rust-cargo' from project where slug = 'warmup'
      returning project_id`;
        if (row === undefined) throw new Error('no seeded project "warmup"');
        return trustId<ProjectId>(row.project_id);
    });
    await publishRelease(ctx, { kind: 'user', claims: claimsOf(TEACHER) }, project, archive, archive, 'exam', null, null);
    start = new Date(Date.now() + 2 * MINUTE);
    deadline = new Date(start.getTime() + 90 * MINUTE);
    await createExam(ctx, claimsOf(TEACHER), project, { start, deadline, closesAt: null, telemetry: true });
});

afterAll(async () => {
    if (project !== undefined)
        await asUser(sql, claimsOf(TEACHER), async tx => {
            await tx`select app.close_exam(${project})`;
            await tx`select app.archive_project(${project}, true)`;
        });
    await sql.end({ timeout: 5 });
});

test('before it is marked ready, an exam with telemetry has no exam session and its students no token', async () => {
    expect(await syncCollector(ctx, claimsOf(TEACHER), project)).toEqual({ kind: 'none' });
    expect(collector.calls).toEqual([]);
    expect(await stateOf(project)).toBe('waiting');
    expect((await examSettings(ctx, claimsOf(ALICE), project, ISSUER)).telemetry).toBeNull();
});

test('until it is marked ready, staff turn proctoring off and on again, its dates unchanged, and a student cannot', async () => {
    const telemetryOf = async () => (await asUser(sql, claimsOf(TEACHER), tx => staffExam(tx, project)))?.telemetry;
    await setExamTelemetry(ctx, claimsOf(ASSISTANT), project, false);
    expect(await telemetryOf()).toBe(false);
    await expect(setExamTelemetry(ctx, claimsOf(ALICE), project, true)).rejects.toThrow();
    expect(await telemetryOf()).toBe(false);
    await setExamTelemetry(ctx, claimsOf(TEACHER), project, true);
    expect(await telemetryOf()).toBe(true);
    const x = await asUser(sql, claimsOf(TEACHER), tx => staffExam(tx, project));
    expect([x?.start.getTime(), x?.deadline.getTime()]).toEqual([start.getTime(), deadline.getTime()]);
    expect(collector.calls).toEqual([]);
});

test('marked ready while the collector is down, the exam stays ready without proctoring, and Retry makes one exam session however often it runs', async () => {
    collector.down = true;
    await markReady(ctx, claimsOf(TEACHER), project);
    expect(await syncCollector(ctx, claimsOf(TEACHER), project)).toMatchObject({ kind: 'failed', why: expect.stringMatching(/could not be reached/) });
    expect(await stateOf(project)).toBe('missing');
    expect(await sessionOf(project)).toBeNull();
    expect((await examSettings(ctx, claimsOf(ALICE), project, ISSUER)).telemetry, 'students get no token until it works').toBeNull();

    collector.down = false;
    // The collector made the session once already, but its answer was lost: the next POST answers the same one.
    const lost = await collector.create({ ...(creates()[0] as Extract<Call, { method: 'create' }>).body });
    const retried = await syncCollector(ctx, claimsOf(ASSISTANT), project);
    expect(retried).toEqual({ kind: 'created', sessionRef: lost.id });
    expect(await syncCollector(ctx, claimsOf(ASSISTANT), project)).toEqual({ kind: 'synced', sessionRef: lost.id });
    await markReady(ctx, claimsOf(TEACHER), project);
    expect(await syncCollector(ctx, claimsOf(TEACHER), project)).toEqual({ kind: 'synced', sessionRef: lost.id });
    expect(collector.sessions.size).toBe(1);
    expect(await sessionOf(project)).toBe(lost.id);
    expect(await stateOf(project)).toBe('in-step');

    const request = (creates().at(-1) as Extract<Call, { method: 'create' }>).body;
    expect(request).toMatchObject({ externalId: project, title: 'Proctored', publicKey: publicKeyOf(key), startTime: start.getTime() });
    expect(request.publicKey).not.toHaveProperty('d');
    expect(request.endTime).toBe(deadline.getTime() + 5 * MINUTE + SESSION_END_MARGIN_MS);
    expect(request.students.map(s => s.id).toSorted()).toEqual([uid(ALICE), uid(BOB)].toSorted());
    expect(request.students.every(s => s.name !== '' && s.closesAt === deadline.getTime() + 5 * MINUTE)).toBe(true);
});

test('once the exam is ready, proctoring can no longer be turned off', async () => {
    await expect(setExamTelemetry(ctx, claimsOf(TEACHER), project, false)).rejects.toMatchObject({ code: '23514' });
    expect((await asUser(sql, claimsOf(TEACHER), tx => staffExam(tx, project)))?.telemetry).toBe(true);
});

test('a change sends one PATCH with the whole roster and times, recomputed', async () => {
    const before = edits().length;
    await setParticipant(ctx, claimsOf(ASSISTANT), project, uid(ALICE), 30 * 60, 0);
    expect(await syncCollector(ctx, claimsOf(ASSISTANT), project)).toMatchObject({ kind: 'synced' });
    const sent = edits().slice(before);
    expect(sent).toHaveLength(1);
    const body = sent[0]?.body as ExamSessionApi.EditRequest;
    expect(body.title).toBe('Proctored');
    expect(body.students?.map(s => s.id).toSorted()).toEqual([uid(ALICE), uid(BOB)].toSorted());
    expect(body.students?.find(s => s.id === uid(ALICE))?.deadline).toBe(deadline.getTime() + 30 * MINUTE);
    expect(body.startTime).toBe(start.getTime());
    expect(body.endTime, "the latest close is Alice's, with her extra time").toBe(deadline.getTime() + 35 * MINUTE + SESSION_END_MARGIN_MS);
    expect(await stateOf(project)).toBe('in-step');
});

test('a removed participant disappears from the roster, and gets no settings', async () => {
    await removeParticipant(ctx, claimsOf(TEACHER), project, uid(BOB));
    await syncCollector(ctx, claimsOf(TEACHER), project);
    expect(
        edits()
            .at(-1)
            ?.body.students?.map(s => s.id),
    ).toEqual([uid(ALICE)]);
    const session = await sessionOf(project);
    expect(collector.sessions.get(session ?? '')?.students.map(s => s.id)).toEqual([uid(ALICE)]);
    await expect(examSettings(ctx, claimsOf(BOB), project, ISSUER)).rejects.toMatchObject({ status: 404 });
});

test('a change the collector did not take leaves proctoring out of date until Retry sends it', async () => {
    collector.down = true;
    await shiftExam(ctx, claimsOf(TEACHER), project, { kind: 'delay', ms: MINUTE });
    expect(await syncCollector(ctx, claimsOf(TEACHER), project)).toMatchObject({ kind: 'failed' });
    expect(await stateOf(project)).toBe('behind');
    collector.down = false;
    expect(await syncCollector(ctx, claimsOf(TEACHER), project)).toMatchObject({ kind: 'synced' });
    expect(edits().at(-1)?.body.startTime).toBe(start.getTime() + MINUTE);
    expect(await stateOf(project)).toBe('in-step');
});

test('renaming the project renames the exam session', async () => {
    await asUser(sql, claimsOf(TEACHER), tx => tx`update project set title = 'Proctored final' where project_id = ${project}`);
    expect(await stateOf(project)).toBe('behind');
    await syncCollector(ctx, claimsOf(TEACHER), project);
    expect(edits().at(-1)?.body.title).toBe('Proctored final');
    expect(await stateOf(project)).toBe('in-step');
});

test("a participant's settings carry the exam session's endpoint and a token whose subject is them and audience the session", async () => {
    const session = await sessionOf(project);
    const settings = await examSettings(ctx, claimsOf(ALICE), project, ISSUER);
    expect(examSettingsSchema.parse(settings)).toEqual(settings);
    expect(settings.telemetry?.websocketURL).toBe(`wss://collector.test/ws/student/${session}`);
    const { payload } = await jwtVerify(settings.telemetry?.token ?? '', verifier, { algorithms: ['EdDSA'], issuer: ISSUER, audience: session ?? '', subject: uid(ALICE) });
    expect(typeof payload.aud).toBe('string');
    expect(new Date((payload.exp ?? 0) * 1000).toISOString()).toBe(settings.telemetry?.expiresAt);
    expect(payload.exp).toBe(Math.ceil(Date.parse(settings.timings.closesAt) / 1000) + 15 * 60);
    expect(payload.nbf).toBe(Math.floor(Date.parse(settings.timings.start) / 1000) - 5 * 60);

    await expect(examSettings(ctx, claimsOf(TEACHER), project, ISSUER), 'staff are no participant').rejects.toMatchObject({ status: 404 });
    const unconfigured: Context = { ...ctx, config: config, collector: null };
    expect((await examSettings(unconfigured, claimsOf(ALICE), project, ISSUER)).telemetry, 'without proctoring, never a token').toBeNull();
});

test('a student cannot open the dashboard', async () => {
    await expect(dashboardLaunch(ctx, claimsOf(ALICE), project, ISSUER)).rejects.toMatchObject({ code: '42501' });
    await expect(dashboardLaunch(ctx, claimsOf(BOB), project, ISSUER)).rejects.toMatchObject({ code: '42501' });
});

test("staff open the dashboard at the session's address, with a launch token for them that verifies", async () => {
    const session = await sessionOf(project);
    const url = await dashboardLaunch(ctx, claimsOf(ASSISTANT), project, ISSUER);
    expect(`${url.origin}${url.pathname}`).toBe(`https://collector.test/sessions/${session}/`);
    const token = url.hash.replace(/^#token=/, '');
    const { payload } = await jwtVerify(token, verifier, { algorithms: ['EdDSA'], issuer: ISSUER, audience: session ?? '', subject: uid(ASSISTANT) });
    expect(payload).toMatchObject({ role: 'staff', name: expect.any(String) });
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(60);
    expect(payload.jti).toBeTypeOf('string');
});

test('closing the exam ends its session; afterwards only the title reaches it', async () => {
    const session = (await sessionOf(project)) ?? '';
    const before = Date.now();
    await closeExam(ctx, claimsOf(TEACHER), project);
    expect(await syncCollector(ctx, claimsOf(TEACHER), project)).toMatchObject({ kind: 'synced' });
    const ended = edits().at(-1)?.body;
    expect(Object.keys(ended ?? {}).toSorted()).toEqual(['endTime', 'title']);
    expect(ended?.endTime).toBeGreaterThanOrEqual(before);
    expect(collector.sessions.get(session)?.ended).toBe(true);

    await asUser(sql, claimsOf(TEACHER), tx => tx`update project set title = 'Proctored, closed' where project_id = ${project}`);
    expect(await syncCollector(ctx, claimsOf(TEACHER), project)).toMatchObject({ kind: 'synced' });
    expect(edits().at(-1)?.body).toEqual({ title: 'Proctored, closed' });
    expect(collector.sessions.get(session)?.title).toBe('Proctored, closed');
    expect(await stateOf(project)).toBe('in-step');
});
