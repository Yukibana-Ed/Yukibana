/**
 * SPDX-License-Identifier: MIT
 */
import { ILogger, nls } from '@theia/core';
import { FrontendApplicationContribution, StatusBar, StatusBarAlignment } from '@theia/core/lib/browser';
import { ApplicationServer } from '@theia/core/lib/common/application-protocol';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { ConfigProvider } from '@yukibana/ide-ext/lib/browser/config/config-provider';
import { ClientToServerPayload } from '@yukibana/telemetry-protocol';
import { LiveTelemetryService } from '../common/telemetry-protocol';
import { LiveTelemetryClientImpl } from './live-telemetry-client';
import { LiveTelemetryConsentDialog } from './live-telemetry-consent-dialog';

@injectable()
export class LiveTelemetryJournal implements FrontendApplicationContribution {
    @inject(ConfigProvider) protected readonly configProvider!: ConfigProvider;
    @inject(LiveTelemetryService) protected readonly telemetry!: LiveTelemetryService;
    @inject(LiveTelemetryClientImpl) protected readonly client!: LiveTelemetryClientImpl;
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(ApplicationServer) protected readonly appServer!: ApplicationServer;
    @inject(StatusBar) protected readonly statusBar!: StatusBar;
    @inject(ILogger) @named('yukibana:LiveTelemetryJournal') protected readonly logger!: ILogger;

    /**
     * Whether live telemetry starts. False, always, for now: its switch was `telemetry.liveTypingStats` in `yukibana.json`,
     * which is gone (exam design, decision 3). The exam settings' `telemetry` block becomes the switch in I2.
     */
    protected readonly enabled: boolean = false;

    async configure(): Promise<void> {
        void this.logger.info('Initializing');
        void this.client.onStateChanged$(enabled => this.setStatusBarElement(enabled));
        void this.configProvider.ready.then(async config => {
            if (!this.enabled) {
                void this.logger.info('Live telemetry is disabled');
                return;
            }
            const consent = (await new LiveTelemetryConsentDialog().open()) ?? false;
            if (consent) {
                void this.logger.info('Starting telemetry service');
                await this.telemetry.start({
                    projectId: config.projectId ?? '',
                    clientVersion: (await this.appServer.getApplicationInfo())?.version ?? 'unknown',
                    configHash: await this.configProvider.getHash(),
                });
            } else {
                void this.logger.info('Closing workspace');
                await this.workspace.close();
            }
        });
    }

    record(payload: ClientToServerPayload): void {
        this.telemetry.report(payload);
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
