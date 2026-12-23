/**
 * SPDX-License-Identifier: MIT
 */
/* eslint-disable no-null/no-null */ // the exam settings say no telemetry with null, as the registry sends it
import { ILogger } from '@theia/core';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { FileUri } from '@theia/core/lib/node';
import { NotLoggedIn, RegistryError } from '@yukibana/client';
import type { ExamSettings } from '@yukibana/config';
import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, describe, it } from 'vitest';
import { CloudService } from '../common/cloud-protocol';
import { ExamSettingsLookup } from '../common/exam-protocol';
import { CloudClient } from './cloud-client';
import { CloudServiceImpl } from './cloud-service';
import { CloudSessionManager } from './cloud-session-manager';
import { devOverride } from './dev-overrides';
import { ExamStoreImpl, fetchOf } from './exam-store';

const PROJECT = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const NOW = Date.parse('2026-12-23T13:00:00Z');

/** Returns settings of revision `revision` for `PROJECT`, as the registry would answer at `NOW`. */
function settings(revision: number, deadline = '2026-12-23T15:00:00Z'): ExamSettings {
    return {
        version: 1,
        projectId: PROJECT,
        title: 'Final exam',
        revision,
        serverTime: new Date(NOW).toISOString(),
        refreshAfterSec: 60,
        timings: { start: '2026-12-23T13:00:00Z', deadline, closesAt: '2026-12-23T15:05:00Z' },
        telemetry: null,
    };
}

const tempDirs: string[] = [];
function tempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukibana-exam-spec-'));
    tempDirs.push(dir);
    return dir;
}

/** Returns a store in a fresh configuration folder whose registry answers each lookup of `answers` in turn. */
function setup(answers: ExamSettingsLookup[]): { store: ExamStoreImpl; dir: string } {
    const dir = tempDir();
    const store = new ExamStoreImpl();
    Object.assign(store, {
        cloud: { getExamSettings: async () => answers.shift()! } as Partial<CloudService> as CloudService,
        env: { getConfigDirUri: async () => FileUri.create(dir).toString() } as Partial<EnvVariablesServer> as EnvVariablesServer,
        logger: new MockLogger() as ILogger,
    });
    return { store, dir };
}

describe('ExamStoreImpl', () => {
    afterAll(() => {
        for (const dir of tempDirs) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('keeps the settings in its own folder, outside any workspace, readable by this user only', async () => {
        const { store, dir } = setup([{ kind: 'found', settings: settings(1), source: 'registry' }]);
        const state = await store.refresh(PROJECT);
        expect(state.failed).to.equal(false);
        expect(state.exam?.settings.revision).to.equal(1);
        const file = path.join(dir, 'exams', `${PROJECT}.json`);
        expect(fs.existsSync(file)).to.equal(true);
        if (process.platform !== 'win32') {
            expect(fs.statSync(file).mode & 0o777).to.equal(0o600);
        }
        expect((await store.stored(PROJECT))?.settings).to.deep.equal(settings(1));
    });

    it('keeps the last good copy while the registry cannot be reached, and says so', async () => {
        const { store } = setup([{ kind: 'found', settings: settings(1), source: 'registry' }, { kind: 'error', reason: 'fetch failed' }, { kind: 'not-logged-in' }]);
        await store.refresh(PROJECT);
        const offline = await store.refresh(PROJECT);
        expect(offline).to.deep.include({ failed: true, reason: 'fetch failed' });
        expect(offline.exam?.settings.revision).to.equal(1);
        expect((await store.refresh(PROJECT)).exam?.settings.revision).to.equal(1);
    });

    it('takes an extension, and refuses an answer older than the copy kept', async () => {
        const { store } = setup([
            { kind: 'found', settings: settings(2), source: 'registry' },
            { kind: 'found', settings: settings(3, '2026-12-23T15:30:00Z'), source: 'registry' },
            { kind: 'found', settings: settings(2), source: 'registry' },
        ]);
        await store.refresh(PROJECT);
        expect((await store.refresh(PROJECT)).exam?.settings.timings.deadline).to.equal('2026-12-23T15:30:00Z');
        expect((await store.refresh(PROJECT)).exam?.settings.revision).to.equal(3);
        expect((await store.stored(PROJECT))?.settings.revision).to.equal(3);
    });

    it('forgets the copy when the registry says there are none', async () => {
        const { store, dir } = setup([{ kind: 'found', settings: settings(1), source: 'registry' }, { kind: 'none' }]);
        await store.refresh(PROJECT);
        expect((await store.refresh(PROJECT)).exam).to.equal(undefined);
        expect(fs.existsSync(path.join(dir, 'exams', `${PROJECT}.json`))).to.equal(false);
    });

    it('never makes a file name of something that is not a project id', async () => {
        const { store, dir } = setup([{ kind: 'found', settings: settings(1), source: 'registry' }]);
        await store.refresh('../../escape');
        expect(fs.existsSync(path.join(dir, 'exams'))).to.equal(false);
    });

    it('reads a copy that no longer parses as none', async () => {
        const { store, dir } = setup([]);
        fs.mkdirSync(path.join(dir, 'exams'));
        fs.writeFileSync(path.join(dir, 'exams', `${PROJECT}.json`), JSON.stringify({ settings: { version: 99 }, receivedAt: 1, offset: 0 }));
        expect(await store.stored(PROJECT)).to.equal(undefined);
    });

    it("corrects the clock with the registry's serverTime, and not with a file's", () => {
        const answer: ExamSettingsLookup = { kind: 'found', settings: settings(1), source: 'registry' };
        const fetched = fetchOf(answer, NOW - 30_000);
        expect(fetched.kind === 'found' && fetched.exam.offset).to.equal(30_000);
        const fromFile = fetchOf({ ...answer, source: 'file' }, NOW - 30_000);
        expect(fromFile.kind === 'found' && fromFile.exam.offset).to.equal(0);
    });
});

describe('CloudServiceImpl exams', () => {
    /** Returns the service with a registry client faking `client`, logged in, reading `file` as the override if given. */
    function service(client: Partial<CloudClient>, file?: string): CloudServiceImpl {
        const s = new CloudServiceImpl();
        Object.assign(s, {
            client: client as CloudClient,
            sessions: { isLoggedIn: async () => true } as CloudSessionManager,
            logger: new MockLogger() as ILogger,
            examSettingsFile: file,
        });
        return s;
    }

    it("returns the registry's settings, none on a 404, and the reason otherwise", async () => {
        expect(await service({ getExamSettings: async () => settings(1) }).getExamSettings(PROJECT)).to.deep.equal({ kind: 'found', settings: settings(1), source: 'registry' });
        expect(
            await service({
                getExamSettings: async () => {
                    throw new RegistryError(404, 'no exam');
                },
            }).getExamSettings(PROJECT),
        ).to.deep.equal({ kind: 'none' });
        expect(
            await service({
                getExamSettings: async () => {
                    throw new TypeError('fetch failed');
                },
            }).getExamSettings(PROJECT),
        ).to.deep.equal({ kind: 'error', reason: 'fetch failed' });
    });

    it('reads exams off (a 404) as no exams', async () => {
        const s = service({
            getExams: async () => {
                throw new RegistryError(404, 'not found');
            },
        });
        expect(await s.getExams()).to.deep.equal({ kind: 'found', exams: [] });
    });

    it('reads the development file in place of the registry, for the project it names only', async () => {
        const file = path.join(tempDir(), 'exam.json');
        fs.writeFileSync(file, JSON.stringify(settings(4)));
        const s = service({ getExamSettings: async () => settings(1) }, file);
        expect(await s.getExamSettings(PROJECT.toUpperCase())).to.deep.equal({ kind: 'found', settings: settings(4), source: 'file' });
        expect(await s.getExamSettings('0193a1b2-c3d4-7e5f-8a9b-000000000000')).to.deep.equal({ kind: 'none' });
        fs.writeFileSync(file, JSON.stringify({ ...settings(4), version: 2 }));
        expect((await s.getExamSettings(PROJECT)).kind).to.equal('error');
    });

    it('marks a submission that never reached the registry as one to try again, and a refusal as final', async () => {
        const submitting = (error: unknown) => {
            const s = service({
                submit: async () => {
                    throw error;
                },
            });
            Object.assign(s, { submissions: { bundle: () => ({}) } });
            return s.submit(PROJECT, 'id', 'auto');
        };
        expect(await submitting(new TypeError('fetch failed'))).to.deep.include({ ok: false, retryable: true });
        expect(await submitting(new RegistryError(503, 'unavailable'))).to.deep.include({ ok: false, retryable: true });
        expect(await submitting(new RegistryError(403, 'closed'))).to.deep.include({ ok: false, retryable: false });
        expect(await submitting(new NotLoggedIn('the Auth server answered 400'))).to.deep.include({ ok: false, retryable: false });
    });
});

describe('devOverride', () => {
    it('reads the variable, trimmed, in a development build only', () => {
        expect(devOverride({ YUKIBANA_EXAM_SETTINGS: ' /tmp/exam.json ' }, 'YUKIBANA_EXAM_SETTINGS', '0.0.0-dev')).to.equal('/tmp/exam.json');
        expect(devOverride({ YUKIBANA_EXAM_SETTINGS: '/tmp/exam.json' }, 'YUKIBANA_EXAM_SETTINGS', '1.4.0')).to.equal(undefined);
        expect(devOverride({ YUKIBANA_REGISTRY: 'http://localhost:5173' }, 'YUKIBANA_REGISTRY', undefined)).to.equal(undefined);
    });

    it('reads an unset or blank variable as none', () => {
        expect(devOverride({}, 'YUKIBANA_REGISTRY', '0.0.0-dev')).to.equal(undefined);
        expect(devOverride({ YUKIBANA_REGISTRY: '  ' }, 'YUKIBANA_REGISTRY', '0.0.0-dev')).to.equal(undefined);
    });
});
