/**
 * SPDX-License-Identifier: MIT
 */
import { Emitter, ILogger, nls } from '@theia/core';
import { FrontendApplicationContribution, StatusBar, StatusBarAlignment } from '@theia/core/lib/browser';
import { ApplicationServer } from '@theia/core/lib/common/application-protocol';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { ConfigProvider } from '@yukibana/ide-ext/lib/browser/config/config-provider';
import { ExamSession } from '@yukibana/ide-cloud-ext/lib/browser/exam/exam-session';
import { ClientToServerPayload } from '@yukibana/telemetry-protocol';
import { LiveTelemetryService } from '../common/telemetry-protocol';
import { LiveTelemetryClientImpl } from './live-telemetry-client';
import { LiveTelemetryConsentDialog } from './live-telemetry-consent-dialog';
import { LiveTelemetryPolicy } from './live-telemetry-policy';

/**
 * Starts and stops live telemetry as {@link LiveTelemetryPolicy} decides from the exam settings: when the exam of the
 * window's project has a `telemetry` block, the consent dialog opens; accepting starts it, declining closes the
 * project, as the dialog says. Entries are recorded only while it runs, and the exam banner shows the connection.
 */
@injectable()
export class LiveTelemetryJournal implements FrontendApplicationContribution {
    @inject(ConfigProvider) protected readonly configProvider!: ConfigProvider;
    @inject(LiveTelemetryService) protected readonly telemetry!: LiveTelemetryService;
    @inject(LiveTelemetryClientImpl) protected readonly client!: LiveTelemetryClientImpl;
    @inject(LiveTelemetryPolicy) protected readonly policy!: LiveTelemetryPolicy;
    @inject(ExamSession) protected readonly exams!: ExamSession;
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(ApplicationServer) protected readonly appServer!: ApplicationServer;
    @inject(StatusBar) protected readonly statusBar!: StatusBar;
    @inject(ILogger) @named('yukibana:LiveTelemetryJournal') protected readonly logger!: ILogger;

    /** The project live telemetry runs for (consent given), or is being asked for; `undefined` otherwise. */
    protected project: string | undefined;
    /** `true` while live telemetry runs: entries are recorded only then. */
    protected running = false;

    protected readonly onDidChangeRunningEmitter = new Emitter<boolean>();
    /** Fires with {@link isRunning} when it changes. */
    readonly onDidChangeRunning = this.onDidChangeRunningEmitter.event;

    protected readonly onDidStartEmitter = new Emitter<void>();
    /** Fires once live telemetry started, after the student consented: the sources start then. */
    readonly onDidStart = this.onDidStartEmitter.event;

    configure(): void {
        void this.logger.info('Initializing');
        this.client.onStateChanged$(enabled => this.setStatusBarElement(enabled));
        this.client.onConnectionChanged$(status => this.exams.setProctoring(status));
        this.policy.onDidChange(project => {
            void this.follow(project);
        });
        void this.follow(this.policy.project);
    }

    /** Whether live telemetry runs in this window. */
    get isRunning(): boolean {
        return this.running;
    }

    record(payload: ClientToServerPayload): void {
        if (this.running) {
            this.telemetry.report(payload);
        }
    }

    /** Asks for consent and starts when the policy names a project; stops when it names none any more. */
    protected async follow(project: string | undefined): Promise<void> {
        if (project === this.project) {
            return;
        }
        if (this.project !== undefined) {
            void this.logger.info('Live telemetry no longer asked for: stopping');
            this.project = undefined;
            this.setRunning(false);
            this.telemetry.stop();
            this.exams.setProctoring(undefined);
        }
        if (project === undefined) {
            return;
        }
        this.project = project;
        const consent = (await new LiveTelemetryConsentDialog().open()) ?? false;
        if (this.project !== project) {
            return;
        }
        if (!consent) {
            void this.logger.info('Live telemetry declined: closing the project');
            this.project = undefined;
            await this.workspace.close();
            return;
        }
        void this.logger.info('Starting live telemetry');
        this.setRunning(true);
        this.exams.setProctoring('connecting');
        try {
            await this.telemetry.start({
                projectId: project,
                clientVersion: (await this.appServer.getApplicationInfo())?.version ?? 'unknown',
                configHash: await this.configProvider.getHash().catch(() => ''),
            });
            this.onDidStartEmitter.fire();
        } catch (e) {
            // The backend could not be reached: the exam goes on without live telemetry
            void this.logger.error(`Could not start live telemetry: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    protected setRunning(running: boolean): void {
        if (running !== this.running) {
            this.running = running;
            this.onDidChangeRunningEmitter.fire(running);
        }
    }

    protected setStatusBarElement(enabled: boolean): void {
        if (enabled) {
            void this.statusBar.setElement('remote-view-status', {
                text: '$(codicon-record)',
                alignment: StatusBarAlignment.RIGHT,
                priority: 300,
                tooltip: nls.localize('yukibana/liveTelemetry/streamingTooltip', 'Your session is being recorded. Your teacher may see the files you are editing'),
                className: 'recording-indicator',
            });
        } else {
            void this.statusBar.removeElement('remote-view-status');
        }
    }
}
