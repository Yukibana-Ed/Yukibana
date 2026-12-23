/**
 * SPDX-License-Identifier: MIT
 */

/**
 * The collector's management API (contract 2 of `docs/exams/design.md`): how a backend (the registry, or any other that
 * can sign a JWT) creates and drives exam sessions on the collector. The collector never calls the backend.
 *
 * Every time is milliseconds since the epoch, as `Envelope.ts`. Bodies and answers are JSON.
 *
 * Routes, all under the version prefix so that the collector's version is independent of its callers':
 *
 * | Route                                | Body → answer                                                                |
 * | ------------------------------------ | ---------------------------------------------------------------------------- |
 * | `POST   /api/v1/sessions`            | `CreateRequest` → `CreateResponse`; the same answer again for the same `externalId` |
 * | `GET    /api/v1/sessions/:id`        | → `Status`                                                                   |
 * | `PATCH  /api/v1/sessions/:id`        | `EditRequest` → `Status`                                                     |
 * | `GET    /api/v1/sessions/:id/archive`| → the archive (`application/gzip`, see `archive.ts`), once `state` is `archived` |
 * | `POST   /api/v1/sessions/:id/export` | `ExportRequest` → 202; pushes the archive to long-term storage (later)       |
 * | `DELETE /api/v1/sessions/:id`        | deletes the session and its journals                                         |
 *
 * Every route is scoped to a tenant: a proxy in front of the collector checks the API key and names the tenant in a
 * header it sets itself (removing any such header the request came with). The collector records the tenant on `POST`
 * and answers 404, never 403, for a session of another tenant, so that a caller cannot tell another tenant's ids exist.
 */
export namespace ExamSessionApi {
    /** One student expected in the exam session: the roster's entry. Ids and names only; nothing else about a student reaches the collector. */
    export interface Student {
        /** The student's id, equal to the `sub` of their student JWT (`StudentClaims`). The collector takes a student's identity from it alone. */
        id: string;
        /** The name the dashboard shows. Display only, not unique. */
        name: string;
        /** This student's deadline, extra time included, for the dashboard to display. Decides nothing on the collector. */
        deadline?: number;
        /** This student's close time, extra time included, for the dashboard to display. Decides nothing on the collector. */
        closesAt?: number;
    }

    /**
     * The public half of the backend's signing key: an Ed25519 key as a JWK. The collector accepts EdDSA and nothing
     * else, and, for each exam session, only the key given when that session was created; a key of another type is
     * refused at `POST`, so that a token signed with HS256 and this key as its secret can never pass.
     */
    export interface PublicKey {
        kty: 'OKP';
        crv: 'Ed25519';
        /** The public key, base64url, as RFC 8037 says. */
        x: string;
        alg?: 'EdDSA';
        /** The key's id, which the tokens name in their header; lets the backend rotate keys between exams. */
        kid?: string;
        use?: 'sig';
    }

    /** The body of `POST /api/v1/sessions`. */
    export interface CreateRequest {
        /** The backend's id of the exam. `POST` is idempotent on (tenant, `externalId`): sent again, it creates nothing and answers as the first time. */
        externalId: string;
        /** The exam's title, for the dashboard. */
        title: string;
        /** Every student expected. Only these can connect. */
        students: Student[];
        /** The key every token for this session is checked with (see `PublicKey`). */
        publicKey: PublicKey;
        /** When the session opens: `scheduled` before, `open` from then. */
        startTime: number;
        /** When the session ends: the latest `closesAt` of all students plus a margin. At it, every connection is closed with `CloseCode.SessionEnded`. */
        endTime: number;
    }

    /** The answer to `POST /api/v1/sessions`. The backend stores all of it; none of it is a secret. */
    export interface CreateResponse {
        /** The exam session's id on the collector, the `aud` of every token for it. */
        id: string;
        /** The session's student endpoint, `wss://…/ws/student/<id>`: what the exam settings give the IDE. */
        websocketURL: string;
        /** The session's dashboard, `https://…/sessions/<id>/`, opened with `#token=<launch JWT>` (`LaunchClaims`). */
        dashboardURL: string;
        /** When the collector deletes the session and its journals unless deleted earlier (by default 30 days after `endTime`). */
        expiresAt: number;
    }

    /** The body of `PATCH /api/v1/sessions/:id`. A field left out is unchanged. */
    export interface EditRequest {
        title?: string;
        /** Replaces the whole roster. A student no longer in it is disconnected and cannot connect again. */
        students?: Student[];
        startTime?: number;
        /** Accepted until the session has ended; a time not after now ends it now. */
        endTime?: number;
    }

    /** The body of `POST /api/v1/sessions/:id/export` (phase 5, not served yet). */
    export interface ExportRequest {
        /** A presigned URL of the institution's long-term storage, given at export time and never at creation, since it would have to outlive the exam. */
        uploadUrl: string;
    }

    /**
     * Where a session is. `scheduled` before `startTime`; `open` until `endTime`; `ended` once `endTime` passed (every
     * connection closed, new ones refused); `archived` once the archive is built, right after `ended`. Only the time and
     * `PATCH` move a session forward; nothing moves it back.
     */
    export type State = 'scheduled' | 'open' | 'ended' | 'archived';

    /** The answer to `GET` and `PATCH /api/v1/sessions/:id`. */
    export interface Status {
        state: State;
        /** Students with a live connection now. */
        connected: number;
        /** Students in the roster. */
        expected: number;
        /** When the collector deletes the session (see `CreateResponse.expiresAt`). */
        expiresAt: number;
        /** Present once `state` is `archived`: the archive's size in bytes and its SHA-256 (lowercase hex), for the backend to check what it downloads. */
        archive?: { size: number; sha256: string };
    }
}
