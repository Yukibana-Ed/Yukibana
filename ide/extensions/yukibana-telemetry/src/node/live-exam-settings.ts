/**
 * SPDX-License-Identifier: MIT
 */
import { ILogger } from '@theia/core';
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { FileUri } from '@theia/core/lib/node';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { ExamStore } from '@yukibana/ide-cloud-ext/lib/common/exam-protocol';
import type { ExamSettings } from '@yukibana/config';
import * as fs from 'fs';
import * as path from 'path';
import type { TokenSubject } from './proctoring';

/** The `telemetry` block of exam settings, when it is not `null`: where to connect, with which token, and until when. */
export type TelemetrySettings = NonNullable<ExamSettings['telemetry']>;

/** A project id as a file name may hold it: a uuid, in lower case. */
const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What is remembered of a student session, so that a restarted IDE resumes it rather than starting another. */
interface RememberedSession {
    /** The collector's `Welcome.sessionId`. */
    readonly sessionId: string;
    /** Whose it is and on which exam session: a token for anyone or anything else does not resume it. */
    readonly sub: string;
    readonly aud?: string;
}

/**
 * Live telemetry's view of the IDE's exam settings ({@link ExamStore}, the cloud extension's copy by project, kept
 * outside the workspace): the `telemetry` block, read from the copy kept or fetched afresh, and the student session to
 * resume, kept beside them.
 */
@injectable()
export class LiveExamSettings {
    @inject(ExamStore) protected readonly store!: ExamStore;
    @inject(EnvVariablesServer) protected readonly env!: EnvVariablesServer;
    @inject(ILogger) @named('yukibana:LiveTelemetry') protected readonly logger!: ILogger;

    /** Returns the `telemetry` block of the copy kept for `projectId`, without asking; `undefined` when it has none. */
    async stored(projectId: string): Promise<TelemetrySettings | undefined> {
        const exam = await this.store.stored(projectId).catch(() => undefined);
        return exam?.settings.telemetry ?? undefined;
    }

    /**
     * Asks the registry (or the development file) for `projectId`'s settings again, and returns the `telemetry` block of
     * the copy then kept; `undefined` when it has none. When the registry cannot be reached, the copy kept is the last
     * good one.
     */
    async refetch(projectId: string): Promise<TelemetrySettings | undefined> {
        try {
            const state = await this.store.refresh(projectId);
            return state.exam?.settings.telemetry ?? undefined;
        } catch (e) {
            void this.logger.warn(`Could not refetch the exam settings of ${projectId}: ${e instanceof Error ? e.message : String(e)}`);
            return this.stored(projectId);
        }
    }

    /** Returns the student session to resume for `projectId` and `subject`, if one is remembered for them. */
    async studentSession(projectId: string, subject: TokenSubject): Promise<string | undefined> {
        const file = await this.fileOf(projectId);
        if (file === undefined) {
            return undefined;
        }
        try {
            const kept = JSON.parse(await fs.promises.readFile(file, 'utf8')) as Partial<RememberedSession>;
            return typeof kept.sessionId === 'string' && kept.sub === subject.sub && kept.aud === subject.aud ? kept.sessionId : undefined;
        } catch {
            return undefined;
        }
    }

    /** Remembers `sessionId` as the student session of `projectId` for `subject`. Never rejects. */
    async rememberStudentSession(projectId: string, subject: TokenSubject, sessionId: string): Promise<void> {
        const file = await this.fileOf(projectId);
        if (file === undefined) {
            return;
        }
        const kept: RememberedSession = { sessionId, sub: subject.sub, aud: subject.aud };
        try {
            await fs.promises.mkdir(path.dirname(file), { recursive: true });
            await fs.promises.writeFile(file, JSON.stringify(kept), { mode: 0o600 });
        } catch (e) {
            void this.logger.warn(`Could not remember the student session of ${projectId}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** Returns the file of `projectId`'s student session, beside its exam settings; `undefined` when it is no project id. */
    protected async fileOf(projectId: string): Promise<string | undefined> {
        const id = projectId.toLowerCase();
        return PROJECT_ID.test(id) ? path.join(FileUri.fsPath(await this.env.getConfigDirUri()), 'exams', `${id}.telemetry.json`) : undefined;
    }
}
