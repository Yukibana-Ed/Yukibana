import { test, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { examSettingsSchema } from '@yukibana/config/exam';
import { asUser, connect } from '../../src/lib/server/db.js';
import { s3Bucket } from '../../src/lib/server/storage.js';
import { publishRelease } from '../../src/lib/server/releases.js';
import { project as projectOf, submissions } from '../../src/lib/server/catalogue.js';
import { acceptSubmission } from '../../src/lib/server/submissions.js';
import {
    markReady,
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
import { trustId, type ProjectId, type ReleaseId } from '../../src/lib/ids.js';
import type { Context } from '../../src/lib/server/context.js';
import { ALICE, ASSISTANT, BOB, TEACHER, claimsOf, config, uid } from './env.js';

// A project made an exam, which until then was a draft: made, edited and marked ready
// by staff, sat by Alice with extra time and a start shift, submitted to, and
// not sat by Bob. A second project is made an exam to be delayed, started now
// and turned back into an ordinary project.

const sql = await connect(config.databaseUrl);
const ctx: Context = { config, sql, bucket: s3Bucket(config.s3), collector: null };
const archive = new Uint8Array(readFileSync(createRequire(import.meta.url).resolve('@yukibana/fixtures/repo.tar.gz')));
const MINUTE = 60_000;
const ISSUER = 'http://127.0.0.1:5173';

let project: ProjectId;
let later: ProjectId;
let release: ReleaseId;
let input: ExamInput;

const status = async (p: Promise<unknown>): Promise<unknown> =>
    p.then(
        () => 'resolved',
        (e: unknown) => (typeof e === 'object' && e !== null && 'status' in e ? e.status : e),
    );

/** A new project in the seeded edition, as the teacher, with no dates: a draft. */
const newProject = async (title: string): Promise<ProjectId> => {
    const slug = `exam-${title.toLowerCase().replace(/\W+/g, '-')}-${Date.now().toString(36)}`;
    return asUser(sql, claimsOf(TEACHER), async tx => {
        const [row] = await tx<{ project_id: string }[]>`
      insert into project (edition_id, slug, title, kind)
      select edition_id, ${slug}, ${title}, 'rust-cargo' from project where slug = 'warmup'
      returning project_id`;
        if (row === undefined) throw new Error('no seeded project "warmup"');
        return trustId<ProjectId>(row.project_id);
    });
};

beforeAll(async () => {
    project = await newProject('Midterm');
    later = await newProject('Resit');
    release = trustId<ReleaseId>((await publishRelease(ctx, { kind: 'user', claims: claimsOf(TEACHER) }, project, archive, archive, 'exam', null, null)).releaseId);
});

afterAll(async () => {
    for (const p of [project, later]) {
        if (p === undefined) continue;
        await asUser(sql, claimsOf(TEACHER), async tx => {
            if ((await tx`select 1 from exam where project_id = ${p}`).length > 0) await tx`select app.close_exam(${p})`;
            await tx`select app.archive_project(${p}, true)`;
        });
    }
    await sql.end({ timeout: 5 });
});

test('staff make a project an exam with every student a participant, which students see coming but cannot start', async () => {
    const start = new Date(Date.now() + 60 * MINUTE);
    input = { start, deadline: new Date(start.getTime() + 90 * MINUTE), closesAt: null, telemetry: false };
    await expect(createExam(ctx, claimsOf(ALICE), project, input)).rejects.toMatchObject({ code: '42501' });
    await createExam(ctx, claimsOf(TEACHER), project, input);
    await expect(createExam(ctx, claimsOf(TEACHER), project, input)).rejects.toMatchObject({ code: '23514' });

    const participants = await asUser(
        sql,
        claimsOf(ASSISTANT),
        tx => tx<{ user_id: string }[]>`select user_id from exam_participant where project_id = ${project} order by user_id`,
    );
    expect(participants.map(p => p.user_id)).toEqual([uid(ALICE), uid(BOB)].toSorted());
    const dates = await projectOf(ctx, claimsOf(TEACHER), project);
    expect([dates.availableAfter, dates.deadline, dates.closesAt]).toEqual([start, input.deadline, new Date(input.deadline.getTime() + 5 * MINUTE)].map(d => d.toISOString()));

    const upcoming = (await myExams(ctx, claimsOf(ALICE))).find(x => x.projectId === project);
    expect(upcoming).toMatchObject({ title: 'Midterm', start: start.toISOString(), ready: false, running: false });
    expect(upcoming?.courseCode).not.toBe('');
    expect(upcoming?.courseTitle).not.toBe('');
    expect(upcoming?.closesAt).toBe(new Date(input.deadline.getTime() + 5 * MINUTE).toISOString());
    expect(await myExams(ctx, claimsOf(TEACHER))).toEqual([]);
    expect(await status(projectOf(ctx, claimsOf(ALICE), project))).toBe(404);
});

test('staff move the exam to start now and mark it ready, which pins the release students download', async () => {
    const start = new Date(Date.now() - MINUTE);
    input = { ...input, start, deadline: new Date(start.getTime() + 90 * MINUTE) };
    await editExam(ctx, claimsOf(ASSISTANT), project, input);
    // Open, but not ready: the exam decides, not the window.
    expect(await status(projectOf(ctx, claimsOf(ALICE), project))).toBe(404);
    expect(await markReady(ctx, claimsOf(TEACHER), project)).toBe(release);
    expect(await markReady(ctx, claimsOf(TEACHER), project)).toBe(release);

    const running = (await myExams(ctx, claimsOf(ALICE))).find(x => x.projectId === project);
    expect(running).toMatchObject({ title: 'Midterm', ready: true, running: true });
    const seen = await projectOf(ctx, claimsOf(ALICE), project);
    expect(seen).toMatchObject({ starterReady: true, currentReleaseId: release, canSubmit: true, exam: { start: start.toISOString() } });
    expect((await projectOf(ctx, claimsOf(TEACHER), project)).exam).toBeNull();
});

test("a student's settings carry their own extra time, start shift and revision, and a classmate's do not", async () => {
    const before = await examSettings(ctx, claimsOf(ALICE), project, ISSUER);
    await setParticipant(ctx, claimsOf(TEACHER), project, uid(ALICE), 30 * 60, -5 * 60);
    const alice = await examSettings(ctx, claimsOf(ALICE), project, ISSUER);
    const bob = await examSettings(ctx, claimsOf(BOB), project, ISSUER);

    expect(examSettingsSchema.parse(alice)).toEqual(alice);
    expect(alice).toMatchObject({ projectId: project, title: 'Midterm', telemetry: null });
    expect('examId' in alice).toBe(false);
    expect('submission' in alice).toBe(false);
    expect(alice.timings.start).toBe(new Date(input.start.getTime() - 5 * MINUTE).toISOString());
    expect(alice.timings.deadline).toBe(new Date(input.deadline.getTime() + 25 * MINUTE).toISOString());
    expect(alice.timings.closesAt).toBe(new Date(input.deadline.getTime() + 30 * MINUTE).toISOString());
    expect(bob.timings.deadline).toBe(input.deadline.toISOString());
    expect(alice.revision).toBeGreaterThan(before.revision);
    expect(alice.revision).toBeGreaterThan(bob.revision);
    expect(Math.abs(Date.parse(alice.serverTime) - Date.now())).toBeLessThan(MINUTE);
});

test("moving the exam project's dates from its own settings reaches every participant, and is refused once the exam is closed", async () => {
    const bob = await examSettings(ctx, claimsOf(BOB), project, ISSUER);
    const deadline = new Date(input.deadline.getTime() + 10 * MINUTE);
    await asUser(
        sql,
        claimsOf(ASSISTANT),
        tx => tx`update project set deadline = ${deadline}, closes_at = ${new Date(deadline.getTime() + 5 * MINUTE)} where project_id = ${project}`,
    );
    const moved = await examSettings(ctx, claimsOf(BOB), project, ISSUER);
    expect(moved.revision).toBeGreaterThan(bob.revision);
    expect(moved.timings.deadline).toBe(deadline.toISOString());
    input = { ...input, deadline };
    await expect(asUser(sql, claimsOf(ASSISTANT), tx => tx`update project set closes_at = null where project_id = ${project}`)).rejects.toMatchObject({ code: '23514' });
});

test("a submission during the exam is the project's, and carries the trigger the IDE sent", async () => {
    const auto = await acceptSubmission(ctx, claimsOf(ALICE), project, archive, null, 'auto');
    const manual = await acceptSubmission(ctx, claimsOf(ALICE), project, archive, null);
    const rows = await asUser(
        sql,
        claimsOf(TEACHER),
        tx => tx<{ submission_id: string; trigger: string }[]>`
      select submission_id, trigger::text as trigger from submission where submission_id in (${auto.submissionId}, ${manual.submissionId})`,
    );
    expect(Object.fromEntries(rows.map(r => [r.submission_id, r.trigger]))).toEqual({ [auto.submissionId]: 'auto', [manual.submissionId]: 'manual' });
});

test("the IDE's automatic submission a moment after the deadline is on time, one sent by hand is late, and an automatic one past the grace is late", async () => {
    // Bob has neither extra time nor a start shift: his deadline is the project's. Lateness is read against the
    // deadline as it is when asked, so moving it judges the same submissions again.
    const moveTo = (start: Date, deadline: Date, closesAt: Date) =>
        asUser(sql, claimsOf(ASSISTANT), tx => tx`update project set available_after = ${start}, deadline = ${deadline}, closes_at = ${closesAt} where project_id = ${project}`);
    const late = async (who: string) =>
        Object.fromEntries((await submissions(ctx, claimsOf(who), project, { latest: false, author: uid(BOB) })).map(s => [s.submissionId, s.late]));
    const now = Date.now();
    await moveTo(new Date(now - 10 * MINUTE), new Date(now - 20_000), new Date(now + 5 * MINUTE));
    const auto = await acceptSubmission(ctx, claimsOf(BOB), project, archive, null, 'auto');
    const manual = await acceptSubmission(ctx, claimsOf(BOB), project, archive, null);

    expect(await late(TEACHER)).toEqual({ [auto.submissionId]: false, [manual.submissionId]: true });
    expect(await late(BOB)).toEqual(await late(TEACHER));
    await moveTo(new Date(now - 10 * MINUTE), new Date(now - 2 * MINUTE), new Date(now + 5 * MINUTE));
    expect(await late(TEACHER)).toEqual({ [auto.submissionId]: true, [manual.submissionId]: true });

    await moveTo(input.start, input.deadline, new Date(input.deadline.getTime() + 5 * MINUTE));
});

test('somebody who does not sit the exam gets a 404 for its settings, as for a project that is no exam', async () => {
    await removeParticipant(ctx, claimsOf(TEACHER), project, uid(BOB));
    expect(await status(examSettings(ctx, claimsOf(BOB), project, ISSUER))).toBe(404);
    expect((await myExams(ctx, claimsOf(BOB))).some(x => x.projectId === project)).toBe(false);
    expect(await status(projectOf(ctx, claimsOf(BOB), project))).toBe(404);
    expect(await status(examSettings(ctx, claimsOf(TEACHER), project, ISSUER))).toBe(404);
    expect(await status(examSettings(ctx, claimsOf(ALICE), later, ISSUER))).toBe(404);
    expect(await status(examSettings(ctx, claimsOf(ALICE), trustId<ProjectId>('00000000-0000-4000-8000-000000000000'), ISSUER))).toBe(404);
});

test('with exams off, every exam route is a 404 and no project mentions its exam', async () => {
    const off: Context = { ...ctx, config: { ...config, examsEnabled: false } };
    expect(await status(Promise.resolve().then(() => requireExams(off)))).toBe(404);
    expect(() => requireExams(ctx)).not.toThrow();
    expect((await projectOf(off, claimsOf(ALICE), project)).exam).toBeNull();
});

test('staff delay an exam or start it now, which moves its three times together, and turn it back into a project while it is not ready', async () => {
    const start = new Date(Date.now() + 30 * 24 * 60 * MINUTE);
    await createExam(ctx, claimsOf(TEACHER), later, { ...input, start, deadline: new Date(start.getTime() + 60 * MINUTE), closesAt: null });
    const times = async () => (await asUser(sql, claimsOf(ASSISTANT), tx => staffExam(tx, later))) ?? expect.fail('staff cannot read the exam they made');

    await shiftExam(ctx, claimsOf(ASSISTANT), later, { kind: 'delay', ms: 15 * MINUTE });
    const delayed = await times();
    expect([delayed.start, delayed.deadline, delayed.closes_at].map(d => d.getTime())).toEqual([
        start.getTime() + 15 * MINUTE,
        start.getTime() + 75 * MINUTE,
        start.getTime() + 80 * MINUTE,
    ]);
    expect(await status(shiftExam(ctx, claimsOf(ALICE), later, { kind: 'delay', ms: MINUTE }))).toBe(404);

    await shiftExam(ctx, claimsOf(TEACHER), later, { kind: 'now' });
    const now = await times();
    expect(Math.abs(now.start.getTime() - Date.now())).toBeLessThan(MINUTE);
    expect(now.deadline.getTime() - now.start.getTime()).toBe(60 * MINUTE);

    await deleteExam(ctx, claimsOf(TEACHER), later);
    expect(await asUser(sql, claimsOf(TEACHER), tx => staffExam(tx, later))).toBeNull();
    // An ordinary project again, open now: its window alone decides.
    expect(await status(projectOf(ctx, claimsOf(BOB), later))).toBe('resolved');
});

test('closing the exam fixes its dates', async () => {
    await closeExam(ctx, claimsOf(TEACHER), project);
    await expect(
        asUser(
            sql,
            claimsOf(ASSISTANT),
            tx => tx`update project set deadline = deadline + interval '1 hour', closes_at = closes_at + interval '1 hour' where project_id = ${project}`,
        ),
    ).rejects.toMatchObject({ code: '23514' });
    expect(await status(projectOf(ctx, claimsOf(ALICE), project))).toBe(404);
});
