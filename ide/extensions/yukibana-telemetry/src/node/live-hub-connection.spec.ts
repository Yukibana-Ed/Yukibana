/**
 * SPDX-License-Identifier: MIT
 */
import type { ProctoringStatus } from '@yukibana/ide-cloud-ext/lib/common/exam-model';
import { CloseCode } from '@yukibana/telemetry-protocol';
import { expect } from 'chai';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { TelemetrySettings } from './live-exam-settings';
import { LiveHubConnection } from './live-hub-connection';
import { LiveJournalStore } from './live-journal-store';
import { LiveSessionIdentity } from './live-session-identity';

const PROJECT = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

/** One socket the fake collector accepted: the upgrade's headers and URL, and the messages received. */
interface Accepted {
    readonly socket: WebSocket;
    readonly authorization: string | undefined;
    readonly url: string;
    readonly messages: { events: { payload: { type: string; studentId?: string; projectId?: string; sessionId?: string } }[] }[];
}

/** Returns an unsigned JWT whose payload is `claims`: the IDE never checks the signature. */
function jwt(claims: object): string {
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${part({ alg: 'EdDSA', typ: 'JWT' })}.${part(claims)}.c2lnbmF0dXJl`;
}

/** Waits until `check` holds, at most `ms`. */
async function until(check: () => boolean, ms = 3000): Promise<void> {
    const end = Date.now() + ms;
    while (!check()) {
        if (Date.now() > end) {
            throw new Error('timed out');
        }
        await new Promise(r => setTimeout(r, 10));
    }
}

/** Waits `ms`. */
function sleep(ms: number): Promise<void> {
    return new Promise(r => setTimeout(r, ms));
}

/** Welcomes `socket` to student session `sessionId`. */
function welcome(socket: WebSocket, sessionId = 'student-session-1', resumed = false): void {
    socket.send(
        JSON.stringify({
            events: [
                { v: 2, seq: 0, ts: Date.now(), payload: { type: 'welcome', sessionId, resumed, ackedSeq: 0, serverTime: Date.now(), heartbeatMs: 10_000, maxDocChars: 1e6 } },
            ],
        }),
    );
}

describe('LiveHubConnection', () => {
    let server: WebSocketServer;
    let accepted: Accepted[];
    let hub: LiveHubConnection;
    let statuses: ProctoringStatus[];
    /** The settings kept, and what each refetch answers. */
    let stored: TelemetrySettings | undefined;
    let refetches: number;
    let onRefetch: () => TelemetrySettings | undefined;
    let remembered: string | undefined;

    function settings(token: string): TelemetrySettings {
        return { websocketURL: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws/student/session-a`, token, expiresAt: new Date(Date.now() + 3600_000).toISOString() };
    }

    beforeEach(async () => {
        accepted = [];
        statuses = [];
        refetches = 0;
        remembered = undefined;
        onRefetch = () => stored;
        server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
        await new Promise(r => server.once('listening', r));
        server.on('connection', (socket, req) => {
            const entry: Accepted = { socket, authorization: req.headers.authorization, url: req.url ?? '', messages: [] };
            socket.on('message', data => entry.messages.push(JSON.parse((data as Buffer).toString('utf8'))));
            accepted.push(entry);
        });
        stored = settings(jwt({ sub: 'student-1', aud: 'session-a' }));

        const store = new LiveJournalStore();
        const session = new LiveSessionIdentity();
        Object.assign(session, { appServer: { getApplicationInfo: async () => ({ name: 'test', version: '0.0.0-dev' }) } });
        const logger = { info: async () => {}, warn: async () => {}, error: async () => {}, debug: async () => {} };
        hub = new LiveHubConnection();
        Object.assign(hub, {
            store,
            session,
            logger,
            settings: {
                stored: async () => stored,
                refetch: async () => {
                    refetches++;
                    stored = onRefetch();
                    return stored;
                },
                studentSession: async () => remembered,
                rememberStudentSession: async (_p: string, _s: unknown, id: string) => {
                    remembered = id;
                },
            },
        });
        hub.onStatus(s => statuses.push(s));
    });

    afterEach(async () => {
        hub.dispose();
        for (const a of accepted) {
            a.socket.terminate();
        }
        await new Promise(r => server.close(r));
    });

    /** Starts the hub and waits for its `Hello`. */
    async function startAndHello(): Promise<Accepted> {
        hub.start(PROJECT);
        await until(() => accepted.length === 1 && accepted[0].messages.length === 1);
        return accepted[0];
    }

    it("sends the token as Authorization: Bearer on the upgrade, never in the URL, and the token's sub as the student", async () => {
        const first = await startAndHello();
        expect(first.authorization).to.equal(`Bearer ${stored!.token}`);
        expect(first.url).to.equal('/ws/student/session-a');
        expect(first.url).not.to.contain(stored!.token);
        const hello = first.messages[0].events[0].payload;
        expect(hello).to.include({ type: 'hello', studentId: 'student-1', projectId: PROJECT });
        expect(statuses).to.deep.equal(['connecting']);
        welcome(first.socket);
        await until(() => statuses.includes('connected'));
        expect(remembered).to.equal('student-session-1');
    });

    it('reconnects after a lost connection, resuming its student session', async () => {
        const first = await startAndHello();
        welcome(first.socket);
        await until(() => statuses.includes('connected'));
        first.socket.close(1012); // the collector restarts
        await until(() => accepted.length === 2 && accepted[1].messages.length === 1);
        expect(statuses).to.deep.equal(['connecting', 'connected', 'reconnecting']);
        expect(accepted[1].messages[0].events[0].payload.sessionId).to.equal('student-session-1');
    });

    it('resumes the student session a restarted IDE remembers', async () => {
        remembered = 'student-session-9';
        const first = await startAndHello();
        expect(first.messages[0].events[0].payload.sessionId).to.equal('student-session-9');
    });

    it('stops for good on 4410, the end of the exam session', async () => {
        const first = await startAndHello();
        welcome(first.socket);
        await until(() => statuses.includes('connected'));
        first.socket.close(CloseCode.SessionEnded);
        await until(() => statuses.includes('ended'));
        await sleep(700);
        expect(accepted).to.have.length(1);
        expect(refetches).to.equal(0);
    });

    it('stops for good on 4000, a takeover', async () => {
        const first = await startAndHello();
        first.socket.close(CloseCode.Superseded);
        await until(() => statuses.includes('superseded'));
        await sleep(700);
        expect(accepted).to.have.length(1);
    });

    for (const code of [CloseCode.Unauthorized, CloseCode.Forbidden]) {
        it(`on ${code}, refetches once and stays stopped when the settings carry the same token`, async () => {
            const first = await startAndHello();
            first.socket.close(code);
            await until(() => statuses.includes('refused'));
            await sleep(700);
            expect(refetches).to.equal(1);
            expect(accepted).to.have.length(1);
        });
    }

    it('on a refusal, reconnects once with another token, and stops if that one is refused too', async () => {
        const fresh = jwt({ sub: 'student-1', aud: 'session-a', iat: 2 });
        onRefetch = () => settings(fresh);
        const first = await startAndHello();
        first.socket.close(CloseCode.Forbidden);
        await until(() => accepted.length === 2 && accepted[1].messages.length === 1);
        expect(accepted[1].authorization).to.equal(`Bearer ${fresh}`);
        // The registry would sign yet another token: no matter, a second refusal in a row stops
        onRefetch = () => settings(jwt({ sub: 'student-1', aud: 'session-a', iat: 3 }));
        accepted[1].socket.close(CloseCode.Forbidden);
        await until(() => statuses.includes('refused'));
        await sleep(700);
        expect(refetches).to.equal(1);
        expect(accepted).to.have.length(2);
    });

    it('stays stopped on a refusal when the settings no longer have telemetry', async () => {
        onRefetch = () => undefined;
        const first = await startAndHello();
        first.socket.close(CloseCode.Unauthorized);
        await until(() => statuses.includes('refused'));
        expect(accepted).to.have.length(1);
    });

    it('reconnects with the new token the settings carry before the old one expires', async () => {
        const first = await startAndHello();
        welcome(first.socket);
        await until(() => statuses.includes('connected'));
        const fresh = jwt({ sub: 'student-1', aud: 'session-a', iat: 5 });
        onRefetch = () => settings(fresh);
        await (hub as unknown as { renew(previous: TelemetrySettings): Promise<void> }).renew(stored!);
        await until(() => accepted.length === 2 && accepted[1].messages.length === 1);
        expect(accepted[1].authorization).to.equal(`Bearer ${fresh}`);
        expect(accepted[1].messages[0].events[0].payload.sessionId).to.equal('student-session-1');
    });

    it('keeps the connection when the renewed settings carry the same token', async () => {
        const first = await startAndHello();
        welcome(first.socket);
        await until(() => statuses.includes('connected'));
        await (hub as unknown as { renew(previous: TelemetrySettings): Promise<void> }).renew(stored!);
        await sleep(300);
        expect(accepted).to.have.length(1);
        expect(first.socket.readyState).to.equal(WebSocket.OPEN);
    });
});
