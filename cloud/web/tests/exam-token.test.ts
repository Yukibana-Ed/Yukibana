import { test, expect } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { decodeProtectedHeader, importJWK, jwtVerify } from 'jose';
import {
    launchClaimsOf,
    publicKeyOf,
    signLaunchToken,
    signStudentToken,
    studentClaimsOf,
    studentTokenUseful,
    type LaunchTokenInput,
    type StudentTokenInput,
} from '../src/lib/server/exam-token';
import { signingKeyOf, type ExamSigningKey } from '../src/lib/server/env';
import type { UserId } from '../src/lib/ids';

/** A fresh Ed25519 private JWK with a kid, made as docs/cloud/deploy.md says to make one. */
function newKey(kid: string): ExamSigningKey {
    const jwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    const key = signingKeyOf(JSON.stringify({ ...jwk, kid }));
    if (typeof key === 'string') throw new Error(key);
    return key;
}

const key = newKey('registry-1');
const other = newKey('registry-2');
const verifierOf = (k: ExamSigningKey) => importJWK({ ...publicKeyOf(k) }, 'EdDSA');

const ISSUER = 'https://cloud.yukibana.dev';
const ALICE = '0b0b0b0b-0000-4000-8000-000000000001' as UserId;
const TEACHER = '0b0b0b0b-0000-4000-8000-000000000002' as UserId;
const SESSION = '5e551011-0000-4000-8000-000000000001';
const at = (iso: string) => new Date(iso);
const sec = (iso: string) => Date.parse(iso) / 1000;

test("the collector gets the signing key's public half, with EdDSA and its kid, and never the private part", () => {
    const pub = publicKeyOf(key);
    expect(pub).toEqual({ kty: 'OKP', crv: 'Ed25519', x: key.x, kid: 'registry-1', alg: 'EdDSA', use: 'sig' });
    expect(Object.keys(pub)).not.toContain('d');
    expect(JSON.stringify(pub)).not.toContain(key.d);
});

test('a signing key must be an Ed25519 private JWK with a kid, and the reason never quotes the key', () => {
    const good = JSON.stringify({ kty: 'OKP', crv: 'Ed25519', d: key.d, x: key.x, kid: 'k' });
    expect(signingKeyOf(good)).toEqual({ kty: 'OKP', crv: 'Ed25519', d: key.d, x: key.x, kid: 'k' });
    const refused: [string, RegExp][] = [
        ['not json', /not JSON/],
        ['"a string"', /not a JWK object/],
        [JSON.stringify({ kty: 'EC', crv: 'P-256', d: key.d, x: key.x, kid: 'k' }), /not an Ed25519 key/],
        [JSON.stringify({ kty: 'OKP', crv: 'Ed25519', x: key.x, kid: 'k' }), /no private part/],
        [JSON.stringify({ kty: 'OKP', crv: 'Ed25519', d: key.d, kid: 'k' }), /no public part/],
        [JSON.stringify({ kty: 'OKP', crv: 'Ed25519', d: key.d, x: key.x }), /no kid/],
        [JSON.stringify({ kty: 'OKP', crv: 'Ed25519', d: key.d, x: key.x, kid: '' }), /no kid/],
    ];
    for (const [raw, why] of refused) {
        const got = signingKeyOf(raw);
        expect(got, raw).toMatch(why);
        expect(got as string).not.toContain(key.d);
    }
});

test('a student token names the student and the exam session, and is valid from five minutes before their own start to fifteen after their own close', () => {
    const rows: [string, StudentTokenInput, Partial<ReturnType<typeof studentClaimsOf>>][] = [
        [
            'on time',
            { issuer: ISSUER, student: ALICE, examSession: SESSION, start: at('2027-01-15T08:00:00Z'), closesAt: at('2027-01-15T10:05:00Z'), now: at('2027-01-14T12:00:00Z') },
            { iss: ISSUER, sub: ALICE, aud: SESSION, iat: sec('2027-01-14T12:00:00Z'), nbf: sec('2027-01-15T07:55:00Z'), exp: sec('2027-01-15T10:20:00Z') },
        ],
        [
            'a later start and extra time are their own',
            { issuer: ISSUER, student: ALICE, examSession: SESSION, start: at('2027-01-15T09:00:00Z'), closesAt: at('2027-01-15T11:35:00Z'), now: at('2027-01-15T09:01:30.900Z') },
            { nbf: sec('2027-01-15T08:55:00Z'), exp: sec('2027-01-15T11:50:00Z'), iat: sec('2027-01-15T09:01:30Z') },
        ],
        [
            'times between two seconds give a window at least as wide',
            {
                issuer: ISSUER,
                student: ALICE,
                examSession: SESSION,
                start: at('2027-01-15T08:00:00.700Z'),
                closesAt: at('2027-01-15T10:05:00.200Z'),
                now: at('2027-01-14T12:00:00Z'),
            },
            { nbf: sec('2027-01-15T07:55:00Z'), exp: sec('2027-01-15T10:20:01Z') },
        ],
    ];
    for (const [name, input, want] of rows) {
        const claims = studentClaimsOf(input);
        expect(claims, name).toMatchObject(want);
        expect(typeof claims.aud, `${name}: aud is one string, never an array`).toBe('string');
        expect(Object.keys(claims).toSorted(), name).toEqual(['aud', 'exp', 'iat', 'iss', 'nbf', 'sub']);
    }
});

test('a student token is worth giving only until it expires', () => {
    const claims = studentClaimsOf({
        issuer: ISSUER,
        student: ALICE,
        examSession: SESSION,
        start: at('2027-01-15T08:00:00Z'),
        closesAt: at('2027-01-15T10:00:00Z'),
        now: at('2027-01-15T08:00:00Z'),
    });
    const rows: [string, boolean][] = [
        ['2027-01-15T08:00:00Z', true],
        ['2027-01-15T10:14:59Z', true],
        ['2027-01-15T10:15:00Z', false],
        ['2027-01-16T00:00:00Z', false],
    ];
    for (const [now, useful] of rows) expect(studentTokenUseful(claims, at(now)), now).toBe(useful);
});

test('a launch token names the staff member and the exam session, says staff, and lasts sixty seconds', () => {
    const rows: [LaunchTokenInput, ReturnType<typeof launchClaimsOf>][] = [
        [
            { issuer: ISSUER, staff: TEACHER, name: 'Ada Teacher', examSession: SESSION, now: at('2027-01-15T08:30:00Z'), jti: 'j1' },
            { iss: ISSUER, sub: TEACHER, name: 'Ada Teacher', aud: SESSION, role: 'staff', iat: sec('2027-01-15T08:30:00Z'), exp: sec('2027-01-15T08:31:00Z'), jti: 'j1' },
        ],
        [
            { issuer: 'http://127.0.0.1:5173', staff: TEACHER, name: 'ta@yukibana.local', examSession: 'x', now: at('2027-01-15T08:30:00.999Z'), jti: 'j2' },
            {
                iss: 'http://127.0.0.1:5173',
                sub: TEACHER,
                name: 'ta@yukibana.local',
                aud: 'x',
                role: 'staff',
                iat: sec('2027-01-15T08:30:00Z'),
                exp: sec('2027-01-15T08:31:00Z'),
                jti: 'j2',
            },
        ],
    ];
    for (const [input, want] of rows) expect(launchClaimsOf(input)).toEqual(want);
});

test('a signed student token verifies with the public key the collector got, with EdDSA and the kid, and with no other key', async () => {
    const now = new Date();
    const input: StudentTokenInput = { issuer: ISSUER, student: ALICE, examSession: SESSION, start: now, closesAt: new Date(now.getTime() + 3_600_000), now };
    const { token, expiresAt } = await signStudentToken(key, input);
    expect(decodeProtectedHeader(token)).toEqual({ alg: 'EdDSA', kid: 'registry-1', typ: 'JWT' });
    const { payload } = await jwtVerify(token, await verifierOf(key), { algorithms: ['EdDSA'], issuer: ISSUER, audience: SESSION, subject: ALICE });
    expect(payload).toEqual(studentClaimsOf(input));
    expect(expiresAt.getTime()).toBe((payload.exp ?? 0) * 1000);
    await expect(jwtVerify(token, await verifierOf(other), { algorithms: ['EdDSA'] })).rejects.toMatchObject({ code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' });
});

test('every signed launch token verifies with the public key, has a jti of its own, and no other key accepts it', async () => {
    const input = { issuer: ISSUER, staff: TEACHER, name: 'Ada Teacher', examSession: SESSION, now: new Date() };
    const tokens = await Promise.all([signLaunchToken(key, input), signLaunchToken(key, input)]);
    const jtis = new Set<unknown>();
    for (const token of tokens) {
        const { payload } = await jwtVerify(token, await verifierOf(key), { algorithms: ['EdDSA'], issuer: ISSUER, audience: SESSION, subject: TEACHER });
        expect(payload).toMatchObject({ role: 'staff', name: 'Ada Teacher' });
        expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(60);
        expect(payload.jti).toMatch(/^[0-9a-f-]{36}$/);
        jtis.add(payload.jti);
        await expect(jwtVerify(token, await verifierOf(other), { algorithms: ['EdDSA'] })).rejects.toThrow();
    }
    expect(jtis.size).toBe(2);
});
