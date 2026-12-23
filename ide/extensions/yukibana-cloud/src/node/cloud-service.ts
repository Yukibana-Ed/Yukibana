/**
 * SPDX-License-Identifier: MIT
 */
import { ILogger } from '@theia/core';
import { FileUri } from '@theia/core/lib/node';
import { inject, injectable, named, optional } from '@theia/core/shared/inversify';
import { RegistryError, SubmissionTrigger, unpackStarter } from '@yukibana/client';
import { parseExamSettings } from '@yukibana/config';
import { SubmissionServiceImpl } from '@yukibana/ide-submission-ext/lib/node/submission-service';
import * as fs from 'fs';
import { CloudService, DownloadResult, ProjectListing, ProjectLookup, SubmissionResult, SubmitAvailability } from '../common/cloud-protocol';
import { messageOf } from '../common/errors';
import { ExamListing, ExamSettingsLookup } from '../common/exam-protocol';
import { CloudClient, isRefused } from './cloud-client';
import { CloudSessionManager } from './cloud-session-manager';
import { ExamSettingsOverride } from './dev-overrides';

/** The backend's {@link CloudService}, one for every window, asking the registry as the IDE's one session. */
@injectable()
export class CloudServiceImpl implements CloudService {
    /** The registry, asked as whoever the session is for. */
    @inject(CloudClient) protected readonly client!: CloudClient;
    /** The session, asked whether one is kept when a call fails. */
    @inject(CloudSessionManager) protected readonly sessions!: CloudSessionManager;
    /** Where failed listings and downloads, and entries left out of a starter, are written down. */
    @inject(ILogger) @named('yukibana:CloudService') protected readonly logger!: ILogger;
    /** The submissions prepared for sending, by id. */
    @inject(SubmissionServiceImpl) protected readonly submissions!: SubmissionServiceImpl;
    /** The exam settings file a development build reads in place of the registry, if one was named. */
    @inject(ExamSettingsOverride) @optional() protected readonly examSettingsFile: string | undefined;

    /** Sends a prepared submission; see {@link CloudService.submit}. The submission stays prepared either way. */
    async submit(projectId: string, submissionId: string, trigger: SubmissionTrigger = 'manual'): Promise<SubmissionResult> {
        const bundle = this.submissions.bundle(submissionId);
        if (bundle === undefined) {
            return { ok: false, reason: 'the submission is no longer prepared; submit again' };
        }
        try {
            const result = await this.client.submit(bundle, projectId, trigger);
            return {
                ok: true,
                ...result,
            };
        } catch (e) {
            return {
                ok: false,
                reason: messageOf(e),
                // A 4xx is the registry's answer and stays so; no answer, or a server error, may go next time
                retryable: e instanceof RegistryError ? e.status >= 500 : !isRefused(e),
            };
        }
    }

    /** Returns the person's upcoming and running exams; see {@link CloudService.getExams}. */
    async getExams(): Promise<ExamListing> {
        try {
            return { kind: 'found', exams: await this.client.getExams() };
        } catch (e) {
            // Exams off, or a registry older than exams: there are none to sit
            if (e instanceof RegistryError && e.status === 404) {
                return { kind: 'found', exams: [] };
            }
            if (await this.isLoggedOut(e)) {
                return { kind: 'not-logged-in' };
            }
            void this.logger.warn(`Could not list exams: ${messageOf(e)}`);
            return { kind: 'error', reason: messageOf(e) };
        }
    }

    /** Returns the person's settings for the exam of `projectId`; see {@link CloudService.getExamSettings}. */
    async getExamSettings(projectId: string): Promise<ExamSettingsLookup> {
        if (this.examSettingsFile !== undefined) {
            return this.examSettingsFromFile(this.examSettingsFile, projectId);
        }
        try {
            // The client checks the answer against examSettingsSchema, as parseExamSettings does
            return { kind: 'found', settings: await this.client.getExamSettings(projectId), source: 'registry' };
        } catch (e) {
            if (e instanceof RegistryError && e.status === 404) {
                return { kind: 'none' };
            }
            if (await this.isLoggedOut(e)) {
                return { kind: 'not-logged-in' };
            }
            void this.logger.warn(`Could not get the exam settings of ${projectId}: ${messageOf(e)}`);
            return { kind: 'error', reason: messageOf(e) };
        }
    }

    /**
     * Returns the settings in the development file at `file` when they are for `projectId`, `none` when they are for
     * another project, and `error` when the file cannot be read or does not parse. Read anew on every call, so an edit
     * to the file (an extension, a delay) reaches the IDE at its next refresh, as the registry's would.
     */
    protected async examSettingsFromFile(file: string, projectId: string): Promise<ExamSettingsLookup> {
        let text: string;
        try {
            text = await fs.promises.readFile(file, 'utf8');
        } catch (e) {
            return { kind: 'error', reason: `YUKIBANA_EXAM_SETTINGS: ${messageOf(e)}` };
        }
        const parsed = parseExamSettings(text);
        if (!parsed.ok) {
            void this.logger.warn(`YUKIBANA_EXAM_SETTINGS: ${parsed.error}`);
            return { kind: 'error', reason: `YUKIBANA_EXAM_SETTINGS: ${parsed.error}` };
        }
        return parsed.settings.projectId === projectId.toLowerCase() ? { kind: 'found', settings: parsed.settings, source: 'file' } : { kind: 'none' };
    }

    /** Returns the project, or why there is none; see {@link CloudService.getProjectInfo}. */
    async getProjectInfo(projectId: string): Promise<ProjectLookup> {
        try {
            return { kind: 'found', project: await this.client.project(projectId) };
        } catch (e) {
            if (e instanceof RegistryError && e.status === 404) {
                return { kind: 'not-found' };
            }
            if (await this.isLoggedOut(e)) {
                return { kind: 'not-logged-in' };
            }
            throw e;
        }
    }

    /** Returns the projects the person can see; see {@link CloudService.listProjects}. */
    async listProjects(): Promise<ProjectListing> {
        try {
            return { kind: 'found', projects: await this.client.projects() };
        } catch (e) {
            if (await this.isLoggedOut(e)) {
                return { kind: 'not-logged-in' };
            }
            // The welcome screen shows the reason rather than an empty list, which would read as nothing due
            void this.logger.warn(`Could not list projects: ${e instanceof Error ? e.message : String(e)}`);
            return { kind: 'error', reason: e instanceof Error ? e.message : String(e) };
        }
    }

    /** Returns `true` iff `e`, from a registry call, means nobody is logged in. */
    protected async isLoggedOut(e: unknown): Promise<boolean> {
        return isRefused(e) || !(await this.sessions.isLoggedIn());
    }

    /** Unpacks the project's starter; see {@link CloudService.downloadProject}. */
    async downloadProject(projectId: string, destinationURI: string): Promise<DownloadResult> {
        try {
            const leftOut = await unpackStarter(await this.client.downloadStarter(projectId), FileUri.fsPath(destinationURI));
            for (const entry of leftOut) {
                void this.logger.warn(`Not unpacked from the starter of ${projectId}: ${entry}`);
            }
            return { ok: true, leftOut };
        } catch (e) {
            void this.logger.error(e instanceof Error ? e : String(e));
            return { ok: false, reason: e instanceof Error ? e.message : String(e) };
        }
    }

    /** Returns whether the person may submit now; see {@link CloudService.canSubmitProject}. */
    canSubmitProject(projectId: string): Promise<SubmitAvailability> {
        return this.client.isProjectAcceptingSubmissions(projectId);
    }
}
