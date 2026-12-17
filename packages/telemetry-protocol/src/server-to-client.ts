import type { FilePath, Payload } from './common.js';

export namespace ServerToClient {
    /** First message sent by the server at the start of a session */
    export interface Welcome extends Payload {
        type: 'welcome';
        sessionId: string;
        resumed: boolean;
        ackedSeq: number;
        serverTime: number;
        heartbeatMs: number;
        maxDocChars: number;
    }

    /** Flush cadence parameters */
    export interface Cadence extends Payload {
        type: 'cadence';
        flushMs: number;
        flushNow?: boolean;
    }

    /** Acknowledge journal entries */
    export interface Ack extends Payload {
        type: 'ack';
        seq: number;
    }

    /** Document synchronization request */
    export interface Resync extends Payload {
        type: 'resync';
        file: FilePath;
    }
}

/**
 * WebSocket close codes the collector sends (4000-4999 are application-defined). The IDE retries after a code it does not
 * handle, so a code meant to stop it must be handled by the IDE before the collector sends it.
 */
export const CloseCode = {
    /** A newer connection took over this student session (a second window, or someone else holding the token). */
    Superseded: 4000,
    /** Handshake missing, malformed or too slow. */
    BadHello: 4400,
    /** No valid student token: missing, badly signed, not EdDSA, expired or not yet valid. */
    Unauthorized: 4401,
    /** A valid token that does not open this session: `aud` names another session, `sub` is not (or no longer) in the roster, or the `Hello` names another student. */
    Forbidden: 4403,
    /** The exam session is over (`endTime` passed): the collector refuses new connections for it. Final: the IDE stops and does not retry. */
    SessionEnded: 4410,
} as const;

export type CloseCode = (typeof CloseCode)[keyof typeof CloseCode];

export type ServerToClientPayload = ServerToClient.Welcome | ServerToClient.Cadence | ServerToClient.Ack | ServerToClient.Resync;
