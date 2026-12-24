/**
 * SPDX-License-Identifier: MIT
 */
import { Emitter, ILogger } from '@theia/core';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import type { ProctoringStatus } from '@yukibana/ide-cloud-ext/lib/common/exam-model';
import { Batch, ClientToServerPayload, Envelope, ServerToClient, ServerToClientPayload } from '@yukibana/telemetry-protocol';
import { WebSocket } from 'ws';
import { LiveExamSettings, TelemetrySettings } from './live-exam-settings';
import { LiveJournalStore } from './live-journal-store';
import { LiveSessionIdentity } from './live-session-identity';
import { closeActionOf, renewalDelay, subjectOf, TokenSubject, urlForLog } from './proctoring';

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

/** How long to wait before trying again after the collector refused the `Hello` (4400): sending it again soon changes nothing. */
const BAD_HELLO_RETRY_MS = 60_000;
/** How long the WebSocket upgrade may take before the attempt counts as failed. */
const HANDSHAKE_TIMEOUT_MS = 10_000;

type ConnState = 'idle' | 'connecting' | 'handshaking' | 'open' | 'waiting' | 'stopped';

/**
 * The IDE's WebSocket to the telemetry server (the collector), for one window, from the exam settings of its project:
 * the `telemetry` block's `websocketURL`, and its `token` as `Authorization: Bearer` on the upgrade (never in the URL,
 * which proxies log).
 *
 * The `Hello` names the token's `sub` as the student, the project, and the student session to resume (the one the
 * collector welcomed this IDE to before, kept across restarts by {@link LiveExamSettings}). Lost connections are tried
 * again with backoff, reading the settings kept anew each time. The collector closing the socket says what to do (T3 of
 * the exam plan, as built: it always opens the socket, then closes a refused one):
 * - 4410, the exam session ended, and 4000, another connection took over: stop for good;
 * - 4401 or 4403, the token is refused: stop, fetch the settings once, and connect again only when they carry another
 *   token, once per refusal (a token refused again before any `Welcome` stops it: no loop);
 * - anything else: try again.
 *
 * Before the token's `expiresAt`, the settings are fetched again; another token reconnects with it.
 *
 * Nothing waits on this connection: a collector that cannot be reached never blocks the exam.
 */
@injectable()
export class LiveHubConnection {
    @inject(LiveJournalStore) protected readonly store!: LiveJournalStore;
    @inject(LiveSessionIdentity) protected readonly session!: LiveSessionIdentity;
    @inject(LiveExamSettings) protected readonly settings!: LiveExamSettings;
    @inject(ILogger) @named('yukibana:LiveHubConnection') protected readonly logger!: ILogger;

    protected ws?: WebSocket;
    protected state: ConnState = 'idle';
    protected retryTimer?: ReturnType<typeof setTimeout>;
    protected renewTimer?: ReturnType<typeof setTimeout>;
    protected readonly backoff = new Backoff();

    /** The project whose exam settings say where to connect, once started. */
    protected projectId?: string;
    /** The token the socket was opened with (or is being opened with). */
    protected token?: string;
    /** What the token says of the student and the exam session. */
    protected subject?: TokenSubject;
    /** `true` from a reconnection made with a new token after a refusal until the next `Welcome`: a second refusal then stops. */
    protected retriedAfterRefusal = false;
    /** The status last told, so each change is told once. */
    protected status?: ProctoringStatus;

    protected readonly onCommandEmitter = new Emitter<ServerToClientPayload>();
    readonly onCommand = this.onCommandEmitter.event;

    protected readonly onWelcomeEmitter = new Emitter<ServerToClient.Welcome>();
    readonly onWelcome = this.onWelcomeEmitter.event;

    protected readonly onConnectedEmitter = new Emitter<void>();
    readonly onConnected = this.onConnectedEmitter.event;

    protected readonly onDisconnectedEmitter = new Emitter<void>();
    readonly onDisconnected = this.onDisconnectedEmitter.event;

    protected readonly onStatusEmitter = new Emitter<ProctoringStatus>();
    /** Fires when the connection's status, as the exam banner shows it, changes. */
    readonly onStatus = this.onStatusEmitter.event;

    /** Connects for the exam of `projectId`, unless already started. Returns at once. */
    start(projectId: string): void {
        if (this.state !== 'idle') {
            return;
        }
        void this.logger.info('Starting');
        this.projectId = projectId;
        this.setStatus('connecting');
        void this.connect();
    }

    /** Closes the connection and stops for good. */
    dispose(): void {
        if (this.state === 'stopped') {
            return;
        }
        this.state = 'stopped';
        void this.logger.info('Closing websocket');
        this.clearTimers();
        const ws = this.ws;
        this.ws = undefined;
        ws?.close(1000);
    }

    /**
     * Opens a socket with `telemetry`, or with the `telemetry` block of the settings kept when not given. Stops when
     * the settings kept have none (live telemetry was turned off).
     */
    protected async connect(telemetry?: TelemetrySettings): Promise<void> {
        const projectId = this.projectId;
        if (projectId === undefined || this.state === 'stopped') {
            return;
        }
        this.state = 'connecting';
        const settings = telemetry ?? (await this.settings.stored(projectId));
        if (this.state !== 'connecting') {
            return;
        }
        if (settings === undefined) {
            void this.logger.warn('The exam settings have no telemetry any more: stopping');
            this.dispose();
            return;
        }
        this.token = settings.token;
        this.subject = subjectOf(settings.token);
        if (this.subject === undefined) {
            void this.logger.warn('The telemetry token is not a JWT with a subject; the collector will refuse it');
        } else if (this.session.sessionId === undefined) {
            const resume = await this.settings.studentSession(projectId, this.subject);
            if (this.state !== 'connecting') {
                return;
            }
            if (resume !== undefined) {
                this.session.setSessionId(resume);
            }
        }
        this.scheduleRenewal(settings);

        void this.logger.info(`Connecting to ${urlForLog(settings.websocketURL)}`);
        let ws: WebSocket;
        try {
            ws = new WebSocket(settings.websocketURL, {
                headers: { Authorization: `Bearer ${settings.token}` },
                handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
            });
        } catch (e) {
            // A URL the settings' schema let through but ws refuses: nothing to try again with until the settings change
            void this.logger.error(`Cannot connect to ${urlForLog(settings.websocketURL)}: ${e instanceof Error ? e.message : String(e)}`);
            this.scheduleRetry(BAD_HELLO_RETRY_MS);
            return;
        }
        this.ws = ws;
        ws.on('error', e => {
            if (ws === this.ws) {
                void this.logger.warn(`WebSocket error: ${e.message}`);
            }
        });
        ws.on('open', async () => {
            if (ws === this.ws) {
                this.state = 'handshaking';
                await this.sendHello();
            }
        });
        ws.on('message', data => {
            if (ws === this.ws) {
                // eslint-disable-next-line @typescript/no-base-to-string
                this.onMessage(data.toString());
            }
        });
        ws.on('close', code => this.onClose(ws, code));
    }

    protected onMessage(text: string): void {
        let batch: Batch<ServerToClientPayload>;
        try {
            batch = JSON.parse(text) as Batch<ServerToClientPayload>;
        } catch {
            void this.logger.warn('The collector sent a message that is not JSON');
            return;
        }
        for (const msg of batch.events ?? []) {
            const cmd = msg.payload;
            if (cmd.type === 'ack') {
                this.store.acknowledge(cmd.seq);
            } else if (cmd.type === 'welcome') {
                this.handleWelcome(cmd);
            }
            this.onCommandEmitter.fire(cmd);
        }
    }

    protected async sendHello(): Promise<void> {
        await this.send({
            v: 2,
            seq: 0,
            ts: Date.now(),
            payload: {
                type: 'hello',
                studentId: this.subject?.sub ?? '',
                projectId: this.projectId ?? '',
                sessionId: this.session.sessionId,
                clientVersion: (await this.session.clientVersion) ?? '',
                configHash: this.session.configHash,
            },
        });
    }

    send(payload: Envelope<ClientToServerPayload>): Promise<boolean> {
        return this.sendBatch({ events: [payload] });
    }

    async sendBatch(batch: Batch<ClientToServerPayload>): Promise<boolean> {
        return new Promise(resolve => {
            const ws = this.ws;
            if (!ws || ws.readyState !== WebSocket.OPEN) {
                return resolve(false);
            }
            try {
                ws.send(JSON.stringify(batch), err => resolve(!err));
            } catch (e) {
                void this.logger.error(`Could not send: ${e instanceof Error ? e.message : String(e)}`);
                resolve(false);
            }
        });
    }

    protected handleWelcome(cmd: ServerToClient.Welcome): void {
        this.state = 'open';
        this.backoff.reset();
        this.retriedAfterRefusal = false;
        if (cmd.resumed) {
            // What is still pending goes again with its own numbers; new entries follow both it and the collector
            this.store.acknowledge(cmd.ackedSeq);
            this.store.setSeq(Math.max(this.store.nextSeq, cmd.ackedSeq + 1));
        } else {
            // A new student session: what was pending belonged to another, which the collector no longer has
            this.store.reset();
            this.store.setSeq(cmd.ackedSeq + 1);
        }
        this.session.setSessionId(cmd.sessionId);
        if (this.projectId !== undefined && this.subject !== undefined) {
            void this.settings.rememberStudentSession(this.projectId, this.subject, cmd.sessionId);
        }
        void this.logger.info(`Welcomed to student session ${cmd.sessionId}${cmd.resumed ? ' (resumed)' : ''}`);
        this.setStatus('connected');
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
        const wasOpen = this.state === 'open';
        if (wasOpen) {
            this.onDisconnectedEmitter.fire();
        }
        switch (closeActionOf(code)) {
            case 'ended':
                void this.logger.info('The exam session ended: stopping');
                this.halt('ended');
                return;
            case 'superseded':
                void this.logger.warn('Another connection took over this student session: stopping');
                this.halt('superseded');
                return;
            case 'refused':
                void this.afterRefusal(code);
                return;
            case 'bad-hello':
                this.scheduleRetry(BAD_HELLO_RETRY_MS);
                return;
            case 'retry':
                this.scheduleRetry(this.backoff.next());
                return;
        }
    }

    /**
     * After the collector refused the token (`code` 4401 or 4403): fetches the settings once, and connects again only
     * when they carry another token and this is not already the attempt made after a refusal; otherwise stops.
     */
    protected async afterRefusal(code: number): Promise<void> {
        const projectId = this.projectId;
        const refused = this.token;
        this.state = 'waiting';
        clearTimeout(this.renewTimer);
        if (projectId === undefined || this.retriedAfterRefusal) {
            void this.logger.warn(`The collector refused the token again (${code}): stopping`);
            this.halt('refused');
            return;
        }
        void this.logger.warn(`The collector refused the token (${code}): fetching the exam settings again`);
        const fresh = await this.settings.refetch(projectId);
        if (this.state !== 'waiting') {
            return;
        }
        if (fresh === undefined || fresh.token === refused) {
            void this.logger.warn('The exam settings carry no other token: stopping');
            this.halt('refused');
            return;
        }
        void this.logger.info('The exam settings carry another token: connecting with it');
        this.retriedAfterRefusal = true;
        this.backoff.reset();
        void this.connect(fresh);
    }

    /** Fetches the settings again before the token expires; another token reconnects with it at once. */
    protected scheduleRenewal(settings: TelemetrySettings): void {
        clearTimeout(this.renewTimer);
        const delay = renewalDelay(settings.expiresAt, Date.now());
        if (delay === undefined) {
            return;
        }
        this.renewTimer = setTimeout(() => {
            void this.renew(settings);
        }, delay);
    }

    protected async renew(previous: TelemetrySettings): Promise<void> {
        const projectId = this.projectId;
        if (projectId === undefined || this.state === 'stopped') {
            return;
        }
        void this.logger.info('The telemetry token expires soon: fetching the exam settings again');
        const fresh = await this.settings.refetch(projectId);
        if (this.isStopped() || fresh === undefined) {
            return;
        }
        if (fresh.token === this.token) {
            // Nothing new: an open connection goes on (the collector checks the token only when connecting)
            if (fresh.expiresAt !== previous.expiresAt) {
                this.scheduleRenewal(fresh);
            }
            return;
        }
        void this.logger.info('Got a new telemetry token: reconnecting with it');
        this.reconnect(fresh);
    }

    /** Drops the socket, if any, and connects again at once with `telemetry`. */
    protected reconnect(telemetry: TelemetrySettings): void {
        clearTimeout(this.retryTimer);
        const ws = this.ws;
        const wasOpen = this.state === 'open';
        this.ws = undefined;
        ws?.close(1000);
        if (wasOpen) {
            this.onDisconnectedEmitter.fire();
        }
        this.backoff.reset();
        void this.connect(telemetry);
    }

    protected scheduleRetry(delayMs: number): void {
        this.state = 'waiting';
        this.setStatus('reconnecting');
        void this.logger.warn(`No connection to the collector, retrying in ${Math.round(delayMs)}ms`);
        clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => {
            void this.connect();
        }, delayMs);
    }

    /** Stops for good, telling why. */
    protected halt(status: ProctoringStatus): void {
        this.state = 'stopped';
        this.clearTimers();
        this.setStatus(status);
    }

    /** Whether the connection stopped for good; a method, so that a check after an `await` reads the state anew. */
    protected isStopped(): boolean {
        return this.state === 'stopped';
    }

    protected clearTimers(): void {
        clearTimeout(this.retryTimer);
        clearTimeout(this.renewTimer);
        this.retryTimer = this.renewTimer = undefined;
    }

    protected setStatus(status: ProctoringStatus): void {
        if (status !== this.status) {
            this.status = status;
            this.onStatusEmitter.fire(status);
        }
    }
}
