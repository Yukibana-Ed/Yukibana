import { test, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { examSettingsSchema } from '@yukibana/config/exam';
import { asUser, connect } from '../../src/lib/server/db.js';
import { s3Bucket } from '../../src/lib/server/storage.js';
import { publishRelease } from '../../src/lib/server/releases.js';
import { project as projectOf } from '../../src/lib/server/catalogue.js';
import { acceptSubmission } from '../../src/lib/server/submissions.js';
import {
    armExam,
    closeExam,
    createExam,
    deleteExam,
    editExam,
    examSettings,
    myExams,
    removeParticipant,
    requireExams,
    setParticipant,
    shiftExam,
    staffExam,
    type ExamInput,
} from '../../src/lib/server/exams.js';
import { trustId, type ExamId, type ProjectId, type ReleaseId } from '../../src/lib/ids.js';
import type { Context } from '../../src/lib/server/context.js';
import { ALICE, ASSISTANT, BOB, TEACHER, claimsOf, config, uid } from './env.js';

// An exam of a project of its own, which has no window of its own (a draft), so
// its students see it only through the exam: created, edited and armed by staff,
// sat by Alice with extra time, submitted to, and not sat by Bob.

const sql = await connect(config.databaseUrl);
const ctx: Context = { config, sql, bucket: s3Bucket(config.s3) };
const archive = new Uint8Array(readFileSync(createRequire(import.meta.url).resolve('@yukibana/fixtures/repo.tar.gz')));
const MINUTE = 60_000;

let project: ProjectId;
let release: ReleaseId;
let exam: ExamId;
let input: ExamInput;

const status = async (p: Promise<unknown>): Promise<unknown> =>
    p.then(
        () => 'resolved',
        (e: unknown) => (typeof e === 'object' && e !== null && 'status' in e ? e.status : e),
    );

beforeAll(async () => {
    const slug = `exam-${Date.now().toString(36)}`;
    project = await asUser(sql, claimsOf(TEACHER), async tx => {
        const [row] = await tx<{ project_id: string }[]>`
      insert into project (edition_id, slug, title, kind)
      select edition_id, ${slug}, 'Midterm project', 'rust-cargo' from project where slug = 'warmup'
      returning project_id`;
        if (row === undefined) throw new Error('no seeded project "warmup"');
        return trustId<ProjectId>(row.project_id);
    });
    release = trustId<ReleaseId>((await publishRelease(ctx, { kind: 'user', claims: claimsOf(TEACHER) }, project, archive, archive, 'exam', null, null)).releaseId);
});

afterAll(async () => {
    if (exam !== undefined) await closeExam(ctx, claimsOf(TEACHER), exam);
    if (project !== undefined) await asUser(sql, claimsOf(TEACHER), tx => tx`select app.archive_project(${project}, true)`);
    await sql.end({ timeout: 5 });
});

test('staff create an exam with every student a participant, which students see coming but cannot start', async () => {
    const start = new Date(Date.now() + 60 * MINUTE);
    input = { title: 'Midterm', start, deadline: new Date(start.getTime() + 90 * MINUTE), closesAt: null, telemetry: false, autoSubmit: true, warnBeforeSec: [600, 60] };
    await expect(createExam(ctx, claimsOf(ALICE), project, input)).rejects.toMatchObject({ code: '42501' });
    exam = await createExam(ctx, claimsOf(TEACHER), project, input);

    const participants = await asUser(sql, claimsOf(ASSISTANT), tx => tx<{ user_id: string }[]>`select user_id from exam_participant where exam_id = ${exam} order by user_id`);
    expect(participants.map(p => p.user_id)).toEqual([uid(ALICE), uid(BOB)].toSorted());

    const upcoming = (await myExams(ctx, claimsOf(ALICE))).find(x => x.examId === exam);
    expect(upcoming).toMatchObject({ projectId: project, title: 'Midterm', start: start.toISOString(), armed: false, running: false });
    expect(upcoming?.closesAt).toBe(new Date(input.deadline.getTime() + 5 * MINUTE).toISOString());
    expect(await myExams(ctx, claimsOf(TEACHER))).toEqual([]);
    expect(await status(projectOf(ctx, claimsOf(ALICE), project))).toBe(404);
});

test('staff edit the exam to start now and arm it, which pins the release students download', async () => {
    const start = new Date(Date.now() - MINUTE);
    input = { ...input, title: 'Midterm (room B)', start, deadline: new Date(start.getTime() + 90 * MINUTE), warnBeforeSec: [900, 300, 60] };
    await editExam(ctx, claimsOf(ASSISTANT), exam, input);
    expect(await armExam(ctx, claimsOf(TEACHER), exam)).toBe(release);
    expect(await armExam(ctx, claimsOf(TEACHER), exam)).toBe(release);

    const running = (await myExams(ctx, claimsOf(ALICE))).find(x => x.examId === exam);
    expect(running).toMatchObject({ title: 'Midterm (room B)', armed: true, running: true });
    const seen = await projectOf(ctx, claimsOf(ALICE), project);
    expect(seen).toMatchObject({ starterReady: true, currentReleaseId: release, canSubmit: true, exam: { examId: exam, title: 'Midterm (room B)', start: start.toISOString() } });
    expect((await projectOf(ctx, claimsOf(TEACHER), project)).exam).toBeNull();
});

test("a student's settings carry their own extra time and revision, and a classmate's do not", async () => {
    const before = await examSettings(ctx, claimsOf(ALICE), exam);
    await setParticipant(ctx, claimsOf(TEACHER), exam, uid(ALICE), 30 * 60);
    const alice = await examSettings(ctx, claimsOf(ALICE), exam);
    const bob = await examSettings(ctx, claimsOf(BOB), exam);

    expect(examSettingsSchema.parse(alice)).toEqual(alice);
    expect(alice).toMatchObject({ examId: exam, projectId: project, title: 'Midterm (room B)', telemetry: null, submission: { autoSubmit: true, warnBeforeSec: [900, 300, 60] } });
    expect(alice.timings.start).toBe(input.start.toISOString());
    expect(alice.timings.deadline).toBe(new Date(input.deadline.getTime() + 30 * MINUTE).toISOString());
    expect(alice.timings.closesAt).toBe(new Date(input.deadline.getTime() + 35 * MINUTE).toISOString());
    expect(bob.timings.deadline).toBe(input.deadline.toISOString());
    expect(alice.revision).toBeGreaterThan(before.revision);
    expect(alice.revision).toBeGreaterThan(bob.revision);
    expect(Math.abs(Date.parse(alice.serverTime) - Date.now())).toBeLessThan(MINUTE);
});

test('a submission during the exam is stamped with it and carries the trigger the IDE sent', async () => {
    const auto = await acceptSubmission(ctx, claimsOf(ALICE), project, archive, null, 'auto');
    const manual = await acceptSubmission(ctx, claimsOf(ALICE), project, archive, null);
    const rows = await asUser(
        sql,
        claimsOf(TEACHER),
        tx => tx<{ submission_id: string; exam_id: string | null; trigger: string }[]>`
      select submission_id, exam_id, trigger::text as trigger from submission where submission_id in (${auto.submissionId}, ${manual.submissionId})`,
    );
    expect(Object.fromEntries(rows.map(r => [r.submission_id, { exam: r.exam_id, trigger: r.trigger }]))).toEqual({
        [auto.submissionId]: { exam, trigger: 'auto' },
        [manual.submissionId]: { exam, trigger: 'manual' },
    });
});

test('somebody who does not sit the exam gets a 404 for its settings, as for an exam that does not exist', async () => {
    await removeParticipant(ctx, claimsOf(TEACHER), exam, uid(BOB));
    expect(await status(examSettings(ctx, claimsOf(BOB), exam))).toBe(404);
    expect((await myExams(ctx, claimsOf(BOB))).some(x => x.examId === exam)).toBe(false);
    expect(await status(examSettings(ctx, claimsOf(TEACHER), exam))).toBe(404);
    expect(await status(examSettings(ctx, claimsOf(ALICE), trustId<ExamId>('00000000-0000-4000-8000-000000000000')))).toBe(404);
});

test('with exams off, every exam route is a 404 and no project mentions its exam', async () => {
    const off: Context = { ...ctx, config: { ...config, examsEnabled: false } };
    expect(await status(Promise.resolve().then(() => requireExams(off)))).toBe(404);
    expect(() => requireExams(ctx)).not.toThrow();
    expect((await projectOf(off, claimsOf(ALICE), project)).exam).toBeNull();
});

test('staff delay a later sitting or start it now from its page, which moves its three times together, and delete it while it is not armed', async () => {
    const start = new Date(Date.now() + 30 * 24 * 60 * MINUTE);
    const later = await createExam(ctx, claimsOf(TEACHER), project, { ...input, title: 'Resit', start, deadline: new Date(start.getTime() + 60 * MINUTE), closesAt: null });
    const times = async () =>
        (await asUser(sql, claimsOf(ASSISTANT), async tx => (await staffExam(tx, project, later)) ?? null)) ?? expect.fail('staff cannot read the exam they made');

    await shiftExam(ctx, claimsOf(ASSISTANT), later, { kind: 'delay', ms: 15 * MINUTE });
    const delayed = await times();
    expect([delayed.start, delayed.deadline, delayed.closes_at].map(d => d.getTime())).toEqual([
        start.getTime() + 15 * MINUTE,
        start.getTime() + 75 * MINUTE,
        start.getTime() + 80 * MINUTE,
    ]);
    expect(delayed.title).toBe('Resit');
    expect(await status(shiftExam(ctx, claimsOf(ALICE), later, { kind: 'delay', ms: MINUTE }))).toBe(404);

    // Started now, it would meet the Midterm Alice is sitting, which the database refuses; she sits only one.
    expect(await asUser(sql, claimsOf(TEACHER), tx => tx`select 1 from exam_participant where exam_id = ${later} and user_id = ${uid(ALICE)}`)).toHaveLength(1);
    await expect(shiftExam(ctx, claimsOf(TEACHER), later, { kind: 'now' })).rejects.toMatchObject({ code: '23514' });
    await removeParticipant(ctx, claimsOf(TEACHER), later, uid(ALICE));
    await shiftExam(ctx, claimsOf(TEACHER), later, { kind: 'now' });
    const now = await times();
    expect(Math.abs(now.start.getTime() - Date.now())).toBeLessThan(MINUTE);
    expect(now.deadline.getTime() - now.start.getTime()).toBe(60 * MINUTE);

    await deleteExam(ctx, claimsOf(TEACHER), later);
    expect(await asUser(sql, claimsOf(TEACHER), tx => staffExam(tx, project, later))).toBeNull();
});
