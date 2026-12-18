/**
 * SPDX-License-Identifier: MIT
 */

/**
 * The JWTs of contract 3 of `docs/exams/design.md`: signed by the backend with EdDSA (Ed25519), checked by the collector
 * with the key of the exam session the token names in `aud` (`ExamSessionApi.CreateRequest.publicKey`), and with no other
 * algorithm. Times in claims are seconds since the epoch, as RFC 7519 says, unlike the milliseconds of the management API.
 */

/**
 * What a student token says. The IDE sends it as `Authorization: Bearer` on the student WebSocket's upgrade, never in the
 * URL (proxies log query strings). It is a secret: whoever holds it connects as that student, which the existing
 * "superseded" handling makes visible as a takeover.
 *
 * The collector requires `aud` to be the session in the URL and `sub` to be in that session's roster, and takes the
 * student's identity from `sub`: a `Hello` whose `studentId` differs is refused.
 */
export interface StudentClaims {
    /** The backend that signed it, such as the registry's origin. */
    iss: string;
    /** The student's id, equal to their roster entry's `id`. */
    sub: string;
    /** The exam session's id on the collector. */
    aud: string;
    /** When it was signed. */
    iat: number;
    /** Not valid before: a few minutes before the student's start. */
    nbf: number;
    /** Not valid from: the student's `closesAt` plus a margin. The IDE refetches its exam settings for a new one before then. */
    exp: number;
}

/**
 * What a launch token says: it opens one exam session's dashboard for one staff member. Opened as
 * `dashboardURL#token=<token>`; the dashboard posts it once to the collector, which accepts each `jti` once and answers
 * with its own `__Host-` session cookie for that session alone. Who counts as staff is decided by the backend at each
 * launch; the collector keeps no list of staff.
 */
export interface LaunchClaims {
    /** The backend that signed it. */
    iss: string;
    /** The staff member's id on the backend. */
    sub: string;
    /** The staff member's name, for the dashboard to show who is watching. */
    name: string;
    /** The exam session's id on the collector. */
    aud: string;
    /** Always `staff`; any other role is refused. */
    role: 'staff';
    /** When it was signed. */
    iat: number;
    /** `iat` + 60 seconds: it is meant to be spent at once. */
    exp: number;
    /** A unique id, so that the collector can refuse a token used twice. */
    jti: string;
}
