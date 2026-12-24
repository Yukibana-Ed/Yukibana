/**
 * SPDX-License-Identifier: MIT
 */
import { CloseCode } from '@yukibana/telemetry-protocol';

/*
 * The pure part of the IDE's connection to the telemetry server (the collector): what a student token says, what to do
 * when the collector closes the socket, and when to fetch a fresh token. Nothing here reads a clock or the network, so
 * that it can be tested.
 */

/** A minute in milliseconds. */
const MINUTE = 60 * 1000;

/** What the IDE reads of a student token (contract 3): it never checks the signature, the collector does. */
export interface TokenSubject {
    /** The student's id: `Hello.studentId` must equal it. */
    readonly sub: string;
    /** The exam session the token opens, when it names one as a string. */
    readonly aud?: string;
}

/**
 * Returns the `sub` (and `aud`) of the JWT `token`, read from its payload without checking the signature; `undefined`
 * when `token` is not a JWT or its payload has no string `sub`.
 */
export function subjectOf(token: string): TokenSubject | undefined {
    const parts = token.split('.');
    if (parts.length !== 3) {
        return undefined;
    }
    try {
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { sub?: unknown; aud?: unknown };
        if (typeof payload?.sub !== 'string' || payload.sub === '') {
            return undefined;
        }
        return typeof payload.aud === 'string' ? { sub: payload.sub, aud: payload.aud } : { sub: payload.sub };
    } catch {
        return undefined;
    }
}

/**
 * What the IDE does after the collector closed its socket with `code`:
 * - `ended`: the exam session is over (4410): stop for good;
 * - `superseded`: another connection took over this student session (4000): stop for good;
 * - `refused`: the token was refused (4401: no valid token; 4403: a token that does not open this exam session, or a
 *   `Hello` naming another student): stop, fetch the settings once, and connect again only with another token;
 * - `bad-hello`: the handshake was refused (4400): try again, slowly, since sending the same `Hello` again soon would
 *   change nothing;
 * - `retry`: anything else (the network, a restart of the collector, a proxy): try again with backoff.
 */
export type CloseAction = 'ended' | 'superseded' | 'refused' | 'bad-hello' | 'retry';

/** Returns what to do after a close with `code`; see {@link CloseAction}. */
export function closeActionOf(code: number): CloseAction {
    switch (code) {
        case CloseCode.SessionEnded:
            return 'ended';
        case CloseCode.Superseded:
            return 'superseded';
        case CloseCode.Unauthorized:
        case CloseCode.Forbidden:
            return 'refused';
        case CloseCode.BadHello:
            return 'bad-hello';
        default:
            return 'retry';
    }
}

/** How long before `telemetry.expiresAt` the IDE fetches its settings again for a fresh token: 10 minutes. */
export const RENEW_BEFORE_EXPIRY = 10 * MINUTE;
/** The shortest wait before fetching the settings again for a fresh token: 30 seconds, so a token near its expiry is not asked for in a loop. */
export const MIN_RENEW_DELAY = 30 * 1000;

/**
 * Returns how long to wait, in ms, before fetching the settings again for a fresh token, given `expiresAt` (the
 * settings' `telemetry.expiresAt`) and this computer's clock `now`; `undefined` once `expiresAt` has passed (or cannot
 * be read): the collector checks the token only when connecting, so an open connection goes on, and a refused one
 * fetches the settings by itself.
 *
 * {@link RENEW_BEFORE_EXPIRY} before it, and never sooner than {@link MIN_RENEW_DELAY}.
 */
export function renewalDelay(expiresAt: string, now: number): number | undefined {
    const expiry = Date.parse(expiresAt);
    if (Number.isNaN(expiry) || expiry <= now) {
        return undefined;
    }
    return Math.max(MIN_RENEW_DELAY, expiry - RENEW_BEFORE_EXPIRY - now);
}

/** Returns `url` without its query and fragment, for the log: the token is never in it, but nothing else that may be secret is written either. */
export function urlForLog(url: string): string {
    try {
        const u = new URL(url);
        return `${u.protocol}//${u.host}${u.pathname}`;
    } catch {
        return '(not a URL)';
    }
}
