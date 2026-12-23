/**
 * SPDX-License-Identifier: MIT
 */
import { ILogger } from '@theia/core';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { FileUri } from '@theia/core/lib/node';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { parseExamSettings } from '@yukibana/config';
import * as fs from 'fs';
import * as path from 'path';
import { CloudService } from '../common/cloud-protocol';
import { messageOf } from '../common/errors';
import { clockOffset, ExamFetch, nextStored, StoredExam } from '../common/exam-model';
import { ExamSettingsLookup, ExamStore, ExamStoreState } from '../common/exam-protocol';
import { writeAtomically } from './update/folder';

/** A project id as a file name may hold it: a uuid, in lower case. Anything else is never a file name. */
const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Returns what `lookup`, received when this computer's clock read `receivedAt`, says about the settings to keep. */
export function fetchOf(lookup: ExamSettingsLookup, receivedAt: number): ExamFetch {
    switch (lookup.kind) {
        case 'found':
            // A file's serverTime is when it was written, not now: the laptop's clock is the only one there is
            return {
                kind: 'found',
                exam: { settings: lookup.settings, receivedAt, offset: lookup.source === 'registry' ? clockOffset(lookup.settings.serverTime, receivedAt) : 0 },
            };
        case 'none':
            return { kind: 'none' };
        case 'not-logged-in':
            return { kind: 'unknown', reason: 'not logged in' };
        case 'error':
            return { kind: 'unknown', reason: lookup.reason };
    }
}

/**
 * The backend's {@link ExamStore}: one JSON file per project in `exams/` of the IDE's configuration folder (as assignment
 * updates keep `updates/` there), readable by this user only, since the settings may carry a telemetry token.
 *
 * Asks of one project run one after another, so two windows refreshing at once never write over a newer copy.
 */
@injectable()
export class ExamStoreImpl implements ExamStore {
    /** The registry, asked for the settings. */
    @inject(CloudService) protected readonly cloud!: CloudService;
    /** Where the IDE's configuration folder is. */
    @inject(EnvVariablesServer) protected readonly env!: EnvVariablesServer;
    /** Where a store that cannot be read or written is written down. */
    @inject(ILogger) @named('yukibana:Exam') protected readonly logger!: ILogger;

    /** The last ask of each project, settled or not. */
    protected readonly queues = new Map<string, Promise<unknown>>();

    /** Asks again and keeps what the answer says to; see {@link ExamStore.refresh}. */
    refresh(projectId: string): Promise<ExamStoreState> {
        const id = projectId.toLowerCase();
        return this.serially(id, async () => {
            const lookup = await this.cloud.getExamSettings(id);
            const fetched = fetchOf(lookup, Date.now());
            const stored = await this.read(id);
            const kept = nextStored(stored, fetched);
            if (kept !== stored) {
                await this.write(id, kept).catch(e => this.logger.error(`Could not keep the exam settings of ${id}: ${messageOf(e)}`));
            }
            return fetched.kind === 'unknown' ? { exam: kept, failed: true, reason: fetched.reason } : { exam: kept, failed: false };
        });
    }

    /** Returns the copy kept; see {@link ExamStore.stored}. */
    stored(projectId: string): Promise<StoredExam | undefined> {
        return this.read(projectId.toLowerCase());
    }

    /** Returns the file of `id`'s copy, or `undefined` when `id` is not a project id, which then has none. */
    protected async fileOf(id: string): Promise<string | undefined> {
        return PROJECT_ID.test(id) ? path.join(FileUri.fsPath(await this.env.getConfigDirUri()), 'exams', `${id}.json`) : undefined;
    }

    /** Returns the copy kept for `id`, or `undefined` when there is none, or it cannot be read or no longer parses. */
    protected async read(id: string): Promise<StoredExam | undefined> {
        const file = await this.fileOf(id);
        const text = file === undefined ? undefined : await fs.promises.readFile(file, 'utf8').catch(() => undefined);
        if (text === undefined) {
            return undefined;
        }
        try {
            const raw = JSON.parse(text) as { settings?: unknown; receivedAt?: unknown; offset?: unknown };
            // Checked again: an IDE of another version may have written it
            const parsed = parseExamSettings(JSON.stringify(raw.settings));
            if (!parsed.ok || typeof raw.receivedAt !== 'number' || typeof raw.offset !== 'number') {
                return undefined;
            }
            return { settings: parsed.settings, receivedAt: raw.receivedAt, offset: raw.offset };
        } catch {
            return undefined;
        }
    }

    /** Keeps `exam` as `id`'s copy, or removes the copy when `exam` is `undefined`. */
    protected async write(id: string, exam: StoredExam | undefined): Promise<void> {
        const file = await this.fileOf(id);
        if (file === undefined) {
            return;
        }
        if (exam === undefined) {
            await fs.promises.rm(file, { force: true });
            return;
        }
        await writeAtomically(file, new TextEncoder().encode(JSON.stringify(exam, undefined, 2)), 0o600);
    }

    /** Runs `run` once every earlier ask of `id` has settled, and returns its result. */
    protected serially<T>(id: string, run: () => Promise<T>): Promise<T> {
        const result = (this.queues.get(id) ?? Promise.resolve()).catch(() => undefined).then(run);
        this.queues.set(
            id,
            result.catch(() => undefined),
        );
        return result;
    }
}
