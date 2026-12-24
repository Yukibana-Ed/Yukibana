/**
 * SPDX-License-Identifier: MIT
 */
import { CloseCode } from '@yukibana/telemetry-protocol';
import { expect } from 'chai';
import { describe, it } from 'vitest';
import { closeActionOf, MIN_RENEW_DELAY, RENEW_BEFORE_EXPIRY, renewalDelay, subjectOf, urlForLog } from './proctoring';

/** Returns an unsigned JWT whose payload is `claims`: the IDE never checks the signature. */
function jwt(claims: object): string {
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${part({ alg: 'EdDSA', typ: 'JWT' })}.${part(claims)}.c2lnbmF0dXJl`;
}

describe('subjectOf', () => {
    it("reads the token's sub and aud", () => {
        expect(subjectOf(jwt({ sub: 'student-1', aud: 'session-a', exp: 1 }))).to.deep.equal({ sub: 'student-1', aud: 'session-a' });
    });

    it('leaves out an aud that is not a string', () => {
        expect(subjectOf(jwt({ sub: 'student-1', aud: ['a', 'b'] }))).to.deep.equal({ sub: 'student-1' });
    });

    it('reads a payload in base64url with characters base64 writes otherwise', () => {
        const sub = 'ü?>~'.repeat(10);
        expect(subjectOf(jwt({ sub }))?.sub).to.equal(sub);
    });

    for (const [name, token] of [
        ['no sub', jwt({ aud: 'x' })],
        ['an empty sub', jwt({ sub: '' })],
        ['a sub that is not a string', jwt({ sub: 42 })],
        ['two parts', 'a.b'],
        ['a payload that is not JSON', 'a.bm90IGpzb24.c'],
        ['an empty string', ''],
    ] as const) {
        it(`answers undefined for ${name}`, () => {
            expect(subjectOf(token)).to.equal(undefined);
        });
    }
});

describe('closeActionOf', () => {
    for (const [code, action] of [
        [CloseCode.SessionEnded, 'ended'],
        [CloseCode.Superseded, 'superseded'],
        [CloseCode.Unauthorized, 'refused'],
        [CloseCode.Forbidden, 'refused'],
        [CloseCode.BadHello, 'bad-hello'],
        [1000, 'retry'],
        [1001, 'retry'],
        [1006, 'retry'],
        [1011, 'retry'],
        [4999, 'retry'],
    ] as const) {
        it(`${code} → ${action}`, () => {
            expect(closeActionOf(code)).to.equal(action);
        });
    }
});

describe('renewalDelay', () => {
    const now = Date.parse('2026-12-24T10:00:00Z');

    it('fetches the settings ten minutes before the token expires', () => {
        expect(renewalDelay('2026-12-24T12:00:00Z', now)).to.equal(2 * 3600_000 - RENEW_BEFORE_EXPIRY);
    });

    it('waits at least the minimum when the expiry is near', () => {
        expect(renewalDelay('2026-12-24T10:05:00Z', now)).to.equal(MIN_RENEW_DELAY);
    });

    it('schedules nothing once the token has expired, or when its expiry cannot be read', () => {
        expect(renewalDelay('2026-12-24T10:00:00Z', now)).to.equal(undefined);
        expect(renewalDelay('2026-12-24T09:00:00Z', now)).to.equal(undefined);
        expect(renewalDelay('not a date', now)).to.equal(undefined);
    });
});

describe('urlForLog', () => {
    it('keeps the scheme, host and path only', () => {
        expect(urlForLog('wss://collector.example/ws/student/abc?x=1#y')).to.equal('wss://collector.example/ws/student/abc');
    });

    it('says so when it is no URL', () => {
        expect(urlForLog('nope')).to.equal('(not a URL)');
    });
});
