/**
 * SPDX-License-Identifier: MIT
 */
import { Emitter, ILogger } from '@theia/core';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { Batch, ClientToServerPayload, CloseCode, Envelope, ServerToClient, ServerToClientPayload } from '@yukibana/telemetry-protocol';
import { WebSocket } from 'ws';
import { LiveJournalStore } from './live-journal-store';
import { LiveSessionIdentity } from './live-session-identity';

const WS_URL = 'ws://localhost:5432/ws/student';

class Backoff {
    protected attempt = 0;
    constructor(
        protected readonly baseMs = 500,
        protected readonly maxMs = 10_000,
        protected readonly minMs = 100,
    ) {}

    next(): number {
        const cap = Math.min(this.maxMs, this.baseMs * 2 ** this.attempt);
        this.attempt = Math.min(this.attempt + 1, 30);
        return Math.max(this.minMs, Math.random() * cap);
    }

    reset(): void {
        this.attempt = 0;
    }
}

type ConnState = 'idle' | 'connecting' | 'handshaking' | 'open' | 'waiting' | 'stopped';

const TERMINAL_CODES: Set<number> = new Set([CloseCode.Superseded, CloseCode.Unauthorized, CloseCode.Forbidden]);

@injectable()
export class LiveHubConnection {
    @inject(LiveJournalStore) protected readonly store!: LiveJournalStore;
    @inject(LiveSessionIdentity) protected readonly session!: LiveSessionIdentity;
    @inject(ILogger) @named('yukibana:LiveHubConnection') protected readonly logger!: ILogger;

    protected ws?: WebSocket;
    protected state: ConnState = 'idle';
    protected retryTimer?: ReturnType<typeof setTimeout>;
    protected readonly backoff = new Backoff();

    protected readonly onCommandEmitter = new Emitter<ServerToClientPayload>();
    readonly onCommand = this.onCommandEmitter.event;

    protected readonly onWelcomeEmitter = new Emitter<ServerToClient.Welcome>();
    readonly onWelcome = this.onWelcomeEmitter.event;

    protected readonly onConnectedEmitter = new Emitter<void>();
    readonly onConnected = this.onConnectedEmitter.event;

    protected readonly onDisconnectedEmitter = new Emitter<void>();
    readonly onDisconnected = this.onDisconnectedEmitter.event;

    start(): void {
        if (this.state === 'idle') {
            void this.logger.info('Starting');
            return this.connect();
        }
    }

    dispose(): void {
        this.state = 'stopped';
        void this.logger.info('Closing websocket');
        clearTimeout(this.retryTimer);
        this.ws?.close(1000);
    }

    protected connect(): void {
        this.state = 'connecting';
        void this.logger.info(`Connecting to ${WS_URL}`);
        const ws = new WebSocket(WS_URL);
        this.ws = ws;
        ws.on('error', e => {
            if (this.state !== 'waiting') {
                void this.logger.error(e);
            }
        });
        ws.on('open', async () => {
            this.state = 'handshaking';
            await this.sendHello();
        });
        ws.on('message', e => {
            // eslint-disable-next-line @typescript/no-base-to-string
            const messageString = e.toString();
            void this.logger.info(`WS message: ${messageString}`);
            const batch = JSON.parse(messageString) as Batch<ServerToClientPayload>;
            for (const msg of batch.events) {
                this.onCommandEmitter.fire(msg.payload);
            }
        });
        ws.on('close', code => this.onClose(ws, code));
        this.onCommand(cmd => {
            if (cmd.type === 'ack') {
                this.store.acknowledge(cmd.seq);
            } else if (cmd.type === 'welcome') {
                this.handleWelcome(cmd);
            }
        });
    }

    protected async sendHello(): Promise<void> {
        await this.send({
            v: 2,
            seq: 0,
            ts: Date.now(),
            payload: {
                type: 'hello',
                studentId: this.session.studentId ?? '',
                projectId: this.session.projectId ?? '',
                clientVersion: (await this.session.clientVersion) ?? '',
            },
        });
    }

    send(payload: Envelope<ClientToServerPayload>): Promise<boolean> {
        return this.sendBatch({ events: [payload] });
    }

    async sendBatch(batch: Batch<ClientToServerPayload>): Promise<boolean> {
        return new Promise(resolve => {
            if (!this.ws) {
                void this.logger.warn('WebSocket not initialized');
                return resolve(false);
            }
            try {
                this.ws.send(JSON.stringify(batch), err => resolve(!err));
            } catch {
                void this.logger.error('Error');
                resolve(false);
            }
        });
    }

    protected handleWelcome(cmd: ServerToClient.Welcome): void {
        this.state = 'open';
        this.backoff.reset();
        this.store.acknowledge(cmd.ackedSeq);
        this.store.setSeq(cmd.ackedSeq + 1);
        this.session.setSessionId(cmd.sessionId);
        this.onWelcomeEmitter.fire(cmd);
        this.onConnectedEmitter.fire();
    }

    protected onClose(ws: WebSocket, code: number): void {
        if (ws !== this.ws) {
            return;
        }
        this.ws = undefined;
        if (this.state === 'stopped') {
            return;
        }
        if (TERMINAL_CODES.has(code)) {
            this.state = 'stopped';
            void this.logger.warn('Hub closed the session for good', { code });
            return;
        }
        this.scheduleRetry(code === CloseCode.BadHello ? 60_000 : this.backoff.next());
        this.onDisconnectedEmitter.fire();
    }

    protected scheduleRetry(delayMs: number): void {
        this.state = 'waiting';
        void this.logger.warn(`Lost connection, retrying in ${delayMs}ms`);
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => this.connect(), delayMs);
    }
}
