/**
 * SPDX-License-Identifier: MIT
 */
import { Disposable, DisposableCollection, ILogger } from '@theia/core';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { ClientToServer, ClientToServerPayload } from '@yukibana/telemetry-protocol';
import { LiveSessionContext, LiveTelemetryClient, LiveTelemetryService } from '../common/telemetry-protocol';
import { LiveFlushScheduler } from './live-flush-scheduler';
import { LiveHubConnection } from './live-hub-connection';
import { LiveJournalStore } from './live-journal-store';
import { LiveSessionIdentity } from './live-session-identity';

/**
 * Live telemetry of one window: started by the frontend once the exam settings of its project have a `telemetry`
 * block and the student consented, never otherwise. Entries reported before the start, or after the stop, are dropped.
 */
@injectable()
export class LiveTelemetryServiceImpl implements LiveTelemetryService, Disposable {
    @inject(LiveSessionIdentity) protected readonly session!: LiveSessionIdentity;
    @inject(LiveJournalStore) protected readonly store!: LiveJournalStore;
    @inject(LiveFlushScheduler) protected readonly scheduler!: LiveFlushScheduler;
    @inject(LiveHubConnection) protected readonly hub!: LiveHubConnection;
    @inject(ILogger) @named('yukibana:LiveTelemetryService') protected readonly logger!: ILogger;

    protected client: LiveTelemetryClient | undefined;
    protected started = false;
    /** The last `State` reported, sent again after every `Welcome`. */
    protected lastState: ClientToServer.State | undefined;

    protected readonly toDispose = new DisposableCollection();

    async start(ctx: LiveSessionContext): Promise<void> {
        if (this.started) {
            return;
        }
        this.started = true;
        void this.logger.info(`Starting for project ${ctx.projectId}`);
        this.session.setProjectId(ctx.projectId);
        this.session.setConfigHash(ctx.configHash);
        this.toDispose.push(this.hub.onWelcome(() => this.onWelcome()));
        this.toDispose.push(this.hub.onCommand(command => this.client?.onCommand(command)));
        this.toDispose.push(this.hub.onStatus(status => this.client?.onConnectionChanged(status)));
        this.scheduler.start();
        this.hub.start(ctx.projectId);
        this.client?.onStateChanged(true);
    }

    report(payload: ClientToServerPayload): void {
        if (!this.started) {
            return;
        }
        if (payload.type === 'state') {
            this.lastState = payload;
        }
        this.store.append(payload);
    }

    dispose(): void {
        this.stop();
        this.toDispose.dispose();
    }

    stop(): void {
        if (!this.started) {
            return;
        }
        this.started = false;
        void this.logger.info('Stopping');
        this.hub.dispose();
        this.scheduler.dispose();
        this.store.reset();
        this.client?.onConnectionChanged(undefined);
        this.client?.onStateChanged(false);
    }

    setClient(client: LiveTelemetryClient | undefined): void {
        this.client = client;
    }

    getClient(): LiveTelemetryClient | undefined {
        return this.client;
    }

    /** Sends the workbench's state again after every `Welcome`, so the collector knows it on a new or resumed session alike. */
    protected onWelcome(): void {
        if (this.lastState !== undefined) {
            this.store.append(this.lastState);
        }
    }
}
