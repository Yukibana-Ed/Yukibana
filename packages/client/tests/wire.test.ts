import { test } from 'vitest';
import assert from 'node:assert/strict';
import { Unexpected, decodeCiProjects, decodeExam, decodeExamSettings, decodeList, decodeProject, decodeRelease, decodeSubmission } from '../src/lib/wire.js';

const project = {
    projectId: 'p',
    editionId: 'e',
    courseCode: 'CS-101',
    editionLabel: '2026',
    slug: 'warmup',
    title: 'Warm up',
    kind: 'rust-cargo',
    availableAfter: '2026-10-01T00:00:00Z',
    deadline: null,
    closesAt: null,
    late: false,
    role: 'student',
    starterReady: true,
    currentReleaseId: '00000000-0000-7000-8000-000000000002',
    canSubmit: true,
    mySubmissions: 0,
    myLastSubmittedAt: null,
    exam: null,
};

test('a project the registry answers is read as it is, and a missing optional time reads as none', () => {
    assert.deepEqual(decodeProject(project), project);
    const { deadline: _, ...older } = project;
    assert.equal(decodeProject(older).deadline, null, 'a registry older than a nullable field answers without it');
    const { currentReleaseId: __, ...beforeUpdates } = project;
    assert.equal(decodeProject(beforeUpdates).currentReleaseId, null, 'and a registry from before updates reads as no release to update to');
});

test('a field of the wrong type is refused with a sentence that names it', () => {
    assert.throws(() => decodeProject({ ...project, deadline: 5 }), new Unexpected('the registry answered project.deadline as number, not text'));
    assert.throws(() => decodeProject({ ...project, role: 'janitor' }), /project\.role as "janitor", not a role/);
    assert.throws(() => decodeProject('nothing'), /the registry answered project as something other than an object/);
});

test('an answer with several wrong fields names every one of them', () => {
    assert.throws(
        () => decodeProject({ ...project, deadline: 5, role: 'janitor' }),
        new Unexpected('the registry answered project.deadline as number, not text; the registry answered project.role as "janitor", not a role'),
    );
});

test('an answer with every field wrong names every one of them, none left for a second run', () => {
    const allWrong = Object.fromEntries(Object.keys(project).map(k => [k, Symbol(k)]));
    assert.throws(
        () => decodeProject(allWrong),
        (e: unknown) => {
            const message = e instanceof Error ? e.message : '';
            for (const field of Object.keys(project)) assert.ok(message.includes(`project.${field} as`), field);
            return true;
        },
    );
});

test('an error inside a list names the item and the field', () => {
    const submission = { submissionId: 's', projectId: 'p', submittedAt: 't', byteSize: 1, sha256: 'ab', latest: true, late: false, baseReleaseId: null, author: { userId: 'u' } };
    const list = decodeList(decodeSubmission, 'submissions');
    assert.equal(list([submission])[0]?.author.fullName, null);
    assert.throws(() => list([submission, { ...submission, author: { userId: 7 } }]), /submissions\[1\]\.author\.userId as number, not text/);
    assert.throws(() => list({}), /submissions as something other than a list/);
});

test("a CI job's projects are read with the reason each is skipped, and a moved repository with no project at all", () => {
    const answer = {
        repository: 'ada/course',
        ref: 'refs/heads/main',
        sha: 'a'.repeat(40),
        moved: 'This repository moved to another owner; link it again on the project page.',
        projects: [{ id: 'p', slug: 'warmup', title: 'Warm up', edition: 'Intro, 2026', refused: 'Only tags publish; this run is at refs/heads/main.' }],
    };
    assert.deepEqual(decodeCiProjects(answer), answer);
    assert.deepEqual(decodeCiProjects({ ...answer, moved: null, projects: [] }).projects, []);
    assert.throws(() => decodeCiProjects({ ...answer, projects: [{ ...answer.projects[0], refused: false }] }), /ci projects\.projects\[0\]\.refused as boolean/);
});

test('a release by a linked repository says which repository, and a registry from before links reads as none', () => {
    const release = { releaseId: 'r', label: 'v1', commit: null, starterSize: 1, teacherSize: 2, uploadedAt: '2026-11-18T09:00:00Z', uploadedBy: 'ada', viaToken: false };
    assert.equal(decodeRelease({ ...release, publishedFrom: 'ada/course' }).publishedFrom, 'ada/course');
    assert.equal(decodeRelease(release).publishedFrom, null);
    assert.throws(() => decodeRelease({ ...release, publishedFrom: 7 }), /release\.publishedFrom as number/);
});

test('a project with an exam of the caller carries its hint, and a registry from before exams reads as none', () => {
    const hinted = { ...project, exam: { examId: '01a0b563-aeff-7c42-ae73-5aab2f2b5e01', title: 'Midterm', start: '2026-12-18T13:00:00.000Z' } };
    assert.deepEqual(decodeProject(hinted), hinted);
    const { exam: _, ...older } = project;
    assert.equal(decodeProject(older).exam, null);
    assert.throws(() => decodeProject({ ...project, exam: { examId: 'x', title: 'Midterm' } }), /project\.exam\.start as undefined, not text/);
});

const exam = {
    examId: '01a0b563-aeff-7c42-ae73-5aab2f2b5e01',
    editionId: 'e',
    projectId: '01a0b563-aeff-7c42-ae73-5aab2f2b5a01',
    projectSlug: 'warmup',
    title: 'Midterm',
    start: '2026-12-18T13:00:00.000Z',
    deadline: '2026-12-18T15:30:00.000Z',
    closesAt: '2026-12-18T15:35:00.000Z',
    armed: false,
    running: false,
};

test("the caller's exams are read as the registry lists them, and a wrong field is named in the list", () => {
    assert.deepEqual(decodeList(decodeExam, 'exams')([exam]), [exam]);
    assert.throws(() => decodeList(decodeExam, 'exams')([exam, { ...exam, armed: 'yes' }]), /exams\[1\]\.armed as string, not true or false/);
});

const settings = {
    version: 1,
    examId: '01a0b563-aeff-7c42-ae73-5aab2f2b5e01',
    projectId: '01a0b563-aeff-7c42-ae73-5aab2f2b5a01',
    title: 'Midterm',
    revision: 3,
    serverTime: '2026-12-18T12:59:58.123Z',
    refreshAfterSec: 60,
    timings: { start: '2026-12-18T13:00:00.000Z', deadline: '2026-12-18T15:30:00.000Z', closesAt: '2026-12-18T15:35:00.000Z' },
    submission: { autoSubmit: true, warnBeforeSec: [900, 300, 60] },
    telemetry: null,
};

test("exam settings are read by the contract's own schema, and settings of another version are refused rather than guessed at", () => {
    assert.deepEqual(decodeExamSettings(settings), settings);
    assert.throws(() => decodeExamSettings({ ...settings, version: 2 }), /exam settings\.version as 2, not 1/);
});

test('exam settings that break the contract name every field that does', () => {
    assert.throws(
        () => decodeExamSettings({ ...settings, serverTime: 'yesterday', revision: -1, submission: { autoSubmit: true, warnBeforeSec: [0] } }),
        new Unexpected(
            'the registry answered exam settings.revision as -1, which must be at least 0; ' +
                'the registry answered exam settings.serverTime as "yesterday", not a date and time in UTC; ' +
                'the registry answered exam settings.submission.warnBeforeSec[0] as 0, which must be more than 0',
        ),
    );
});
