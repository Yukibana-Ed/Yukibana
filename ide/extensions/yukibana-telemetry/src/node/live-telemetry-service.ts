/**
 * SPDX-License-Identifier: MIT
 */
import { Disposable, DisposableCollection, ILogger } from '@theia/core';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { IdentityService } from '@yukibana/ide-ext/lib/node/identity-service';
import { ClientToServerPayload, ServerToClient } from '@yukibana/telemetry-protocol';
import { LiveSessionContext, LiveTelemetryClient, LiveTelemetryService } from '../common/telemetry-protocol';
import { LiveFlushScheduler } from './live-flush-scheduler';
import { LiveHubConnection } from './live-hub-connection';
import { LiveJournalStore } from './live-journal-store';
import { LiveSessionIdentity } from './live-session-identity';

@injectable()
export class LiveTelemetryServiceImpl implements LiveTelemetryService, Disposable {
    @inject(LiveSessionIdentity) protected readonly session!: LiveSessionIdentity;
    @inject(LiveJournalStore) protected readonly store!: LiveJournalStore;
    @inject(LiveFlushScheduler) protected readonly scheduler!: LiveFlushScheduler;
    @inject(LiveHubConnection) protected readonly hub!: LiveHubConnection;
    @inject(IdentityService) protected readonly identity!: IdentityService;
    @inject(ILogger) @named('yukibana:LiveTelemetryService') protected readonly logger!: ILogger;

    protected client: LiveTelemetryClient | undefined;

    protected readonly toDispose = new DisposableCollection();

    async start(ctx: Omit<LiveSessionContext, 'studentId'>): Promise<void> {
        void this.logger.info('Starting');
        this.toDispose.push(this.hub.onWelcome(e => this.onWelcome(e)));
        const studentId = await this.identity.getIdentity();
        this.session.setStudentId(studentId);
        this.session.setProjectId(ctx.projectId);
        this.session.setConfigHash(ctx.configHash);
        this.hub.onCommand(command => this.client?.onCommand(command));
        this.hub.start();
        this.scheduler.start();
        this.client?.onStateChanged(true);
    }

    report(payload: ClientToServerPayload): void {
        this.store.append(payload);
    }

    dispose(): void {
        this.stop();
        this.toDispose.dispose();
    }

    stop(): void {
        void this.logger.info('Stopping');
        this.client?.onStateChanged(false);
    }

    setClient(client: LiveTelemetryClient | undefined): void {
        this.client = client;
    }

    getClient(): LiveTelemetryClient | undefined {
        return this.client;
    }

    protected onWelcome(welcome: ServerToClient.Welcome): void {
        if (!welcome.resumed) {
            this.store.reset();
        }
    }
}
