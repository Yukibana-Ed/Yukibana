/** The exam tokens the registry signs (contract 3 of docs/exams/design.md):
 *  the student token the IDE connects to the collector with, and the launch
 *  token that opens an exam session's dashboard for one staff member. Both
 *  are EdDSA (Ed25519) JWTs signed with `EXAM_SIGNING_KEY`, which the
 *  collector checks with the public key it was given when the exam session
 *  was created (`publicKeyOf`), and with nothing else.
 *
 *  What goes into a token is decided by the `…ClaimsOf` functions, which are
 *  pure (the time is an argument) and tested as tables; the `sign…`
 *  functions only sign those claims. Who may have a token is not decided
 *  here: the database says who is a participant (`app.exam_settings_for`)
 *  and who is staff (`app.open_exam_dashboard`), and the caller asks it
 *  first. Times in claims are whole seconds since the epoch (RFC 7519),
 *  unlike the milliseconds of the management API.
 */

import { SignJWT, importJWK } from 'jose';
import type { ExamSessionApi, LaunchClaims, StudentClaims } from '@yukibana/telemetry-protocol';
import type { UserId } from '#lib/ids.ts';
import type { ExamSigningKey } from './env';

/** The only algorithm the collector accepts. */
export const EXAM_TOKEN_ALG = 'EdDSA';

/** How long before a student's own start their token becomes valid: their
 *  IDE may connect a little early, and laptops' clocks drift. */
export const STUDENT_TOKEN_EARLY_SEC = 5 * 60;

/** How long after a student's own close their token stays valid: an
 *  upload at the close, or a reconnection just after it, still gets in. The
 *  collector's own end (the latest close plus its margin) is what closes the
 *  connections. */
export const STUDENT_TOKEN_LATE_SEC = 15 * 60;

/** How long a launch token is valid: it is spent at once, by the redirect
 *  that carries it. The collector refuses one valid for more than 5 min. */
export const LAUNCH_TOKEN_TTL_SEC = 60;

/** The public half of `key`, as the collector takes it in every
 *  `CreateRequest`: the curve, the public part `x` and the `kid`, with `alg`
 *  EdDSA and `use` sig, and never the private part `d`. */
export function publicKeyOf(key: ExamSigningKey): ExamSessionApi.PublicKey {
    return { kty: 'OKP', crv: 'Ed25519', x: key.x, kid: key.kid, alg: EXAM_TOKEN_ALG, use: 'sig' };
}

/** Whole seconds since the epoch, rounded down, as JWT times are. */
const seconds = (at: Date): number => Math.floor(at.getTime() / 1000);
/** The same, rounded up: for an end, so it never comes before the instant it stands for. */
const secondsUp = (at: Date): number => Math.ceil(at.getTime() / 1000);

/** What a student token is made of. */
export interface StudentTokenInput {
    /** The registry's canonical origin (`siteOrigin`): who signed it. */
    readonly issuer: string;
    /** The student: their user id, which is their roster entry's `id` on the collector. */
    readonly student: UserId;
    /** The exam session's id on the collector (`exam.session_ref`). */
    readonly examSession: string;
    /** The student's own start, start shift included. */
    readonly start: Date;
    /** The student's own close, start shift and extra time included (capped
     *  at the moment staff closed the exam, as their settings are). */
    readonly closesAt: Date;
    /** When it is signed. */
    readonly now: Date;
}

/** The claims of a student token: `iss`, `sub` the student, `aud` the exam
 *  session as a string (never an array: open decision 13), `iat` now, `nbf`
 *  their own start minus `STUDENT_TOKEN_EARLY_SEC`, `exp` their own close
 *  plus `STUDENT_TOKEN_LATE_SEC` (rounded down and up to whole seconds, so
 *  the token covers at least that window). `exp` may already have passed, for
 *  settings asked for long after the close: the caller decides whether a
 *  token is worth giving (`studentTokenUseful`). */
export function studentClaimsOf(input: StudentTokenInput): StudentClaims {
    return {
        iss: input.issuer,
        sub: input.student,
        aud: input.examSession,
        iat: seconds(input.now),
        nbf: seconds(input.start) - STUDENT_TOKEN_EARLY_SEC,
        exp: secondsUp(input.closesAt) + STUDENT_TOKEN_LATE_SEC,
    };
}

/** Whether a student token with `claims` would still let its holder in at
 *  `now`: false once its `exp` has come, when giving it would only make the
 *  IDE refetch in a loop for a token that never works. */
export const studentTokenUseful = (claims: StudentClaims, now: Date): boolean => claims.exp > seconds(now);

/** What a launch token is made of. */
export interface LaunchTokenInput {
    /** The registry's canonical origin: who signed it. */
    readonly issuer: string;
    /** The staff member opening the dashboard. */
    readonly staff: UserId;
    /** Their name, which the dashboard shows as "Signed in as". */
    readonly name: string;
    /** The exam session's id on the collector. */
    readonly examSession: string;
    /** When it is signed. */
    readonly now: Date;
    /** The token's unique id, which the collector accepts once. */
    readonly jti: string;
}

/** The claims of a launch token: `iss`, `sub` the staff member, `name`,
 *  `aud` the exam session as a string, `role` staff, `iat` now, `exp` now
 *  plus `LAUNCH_TOKEN_TTL_SEC`, and the `jti` given. */
export function launchClaimsOf(input: LaunchTokenInput): LaunchClaims {
    const iat = seconds(input.now);
    return { iss: input.issuer, sub: input.staff, name: input.name, aud: input.examSession, role: 'staff', iat, exp: iat + LAUNCH_TOKEN_TTL_SEC, jti: input.jti };
}

/** `claims` signed with `key`: EdDSA, the key's `kid` in the header, `typ`
 *  JWT. Uses WebCrypto's Ed25519, which the Workers runtime and Node both
 *  have. */
async function sign(key: ExamSigningKey, claims: StudentClaims | LaunchClaims): Promise<string> {
    const privateKey = await importJWK({ kty: key.kty, crv: key.crv, d: key.d, x: key.x }, EXAM_TOKEN_ALG);
    return new SignJWT({ ...claims }).setProtectedHeader({ alg: EXAM_TOKEN_ALG, kid: key.kid, typ: 'JWT' }).sign(privateKey);
}

/** A signed student token, and when it expires (its `exp`), which the
 *  settings give the IDE as `expiresAt` so it refetches before then. */
export async function signStudentToken(key: ExamSigningKey, input: StudentTokenInput): Promise<{ readonly token: string; readonly expiresAt: Date }> {
    const claims = studentClaimsOf(input);
    return { token: await sign(key, claims), expiresAt: new Date(claims.exp * 1000) };
}

/** A signed launch token for `input`, with a fresh random `jti`. */
export async function signLaunchToken(key: ExamSigningKey, input: Omit<LaunchTokenInput, 'jti'>): Promise<string> {
    return sign(key, launchClaimsOf({ ...input, jti: crypto.randomUUID() }));
}
