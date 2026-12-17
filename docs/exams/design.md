# Exam system: design

Dec 17, 2026 · registry (`cloud/`), IDE (`ide/`), shared packages (`packages/`), telemetry server (closed repository). The implementation plan is `claude/Exam system plan.md`.

## Goal

A teacher creates exam sittings from any assignment (project). Each sitting has its own dates, participants and settings. Students get settings made for them; the IDE downloads the assignment as usual, applies the exam settings and, when the sitting has telemetry, connects to the telemetry server. Yukibana works fully without the telemetry server.

## Glossary

The words below are used the same way in the registry, the IDE and the telemetry server. "Session" alone is ambiguous: the hub protocol already uses `sessionId` for one student's IDE session.

| Word | Meaning |
| --- | --- |
| **Exam** (registry) | One sitting of a project: dates, participants, settings, state. A project can have several. |
| **Exam session** (telemetry server) | What the telemetry server holds for one exam: roster, public key, times, journals. Created when the exam is armed. |
| **Student session** (telemetry server) | One IDE connection's resumable journal, as in the hub protocol today (`Hello.sessionId`, `Welcome.sessionId`). An exam session holds many. |
| **Collector** | The telemetry server: management API, student and teacher WebSockets, dashboard. |
| **Tenant** | An institution using the collector, identified by its API key. |

## Decisions

| # | Decision |
| --- | --- |
| 1 | An exam is separate from its project and links to it. Several exams per project (resits, two sittings of one class); a project can be reused as an exercise. |
| 2 | Settings are per student: the registry returns each student's own times, extra time included. |
| 3 | `telemetry.liveTypingStats` is removed from `yukibana.json`; the exam settings are the only switch for live telemetry. |
| 4 | The collector stays closed source and optional; the registry is replaceable by another backend. They share only public contracts: the exam settings, the collector's management API, the JWT claims, and the telemetry protocol. |
| 5 | The collector runs in the cloud, separate from the registry, as **one service holding many exam sessions** (not one instance per exam). Isolation between sessions is logical and tested. |
| 6 | The management API is protected by per-institution API keys, checked by a proxy in front of the collector (e.g. Traefik). The collector scopes every session to the tenant that created it. |
| 7 | Staff (owners and assistants) manage exams. |
| 8 | At the deadline: warnings, then automatic submission. Later: accept late submissions close to the version at the deadline, compared through telemetry. |
| 9 | Out of scope for now: the analysis server and replay. Long-term storage comes late. |

## Architecture

```text
                              ┌──────────── controlled by the institution ────────────┐
  Telemetry dashboard ◀─ live ─┐                                                       │
   (teachers, per session)     │      init / edit / archive        ┌──────────┐       │
                          ┌────┴─────┐ ◀──────────────────────────  │ Registry │       │
  IDE ── WebSocket + JWT ▶│ Collector│                              └────┬─────┘       │
   │                      └────┬─────┘ ─ ─ archive (later) ─ ─▶ Long-term storage      │
   │                           │                                       ▲               │
   │                   short-term storage                              │               │
   └──────────────── settings, starter, submissions ───────────────────┘               │
                              └───────────────────────────────────────────────────────┘
  Analysis server: later, fed by the collector, flags into the dashboard.
```

- The registry calls the collector; the collector never calls the registry. Any backend that can sign a JWT and call the management API can drive the collector.
- The collector trusts, for each exam session, only the public key given when the session was created.
- Comparable systems: SEB Server with Moodle (exam server beside a learning platform, multi-tenant, teacher auto-login to monitoring), LiveKit and BigBlueButton (backend creates rooms and signs join tokens), LTI 1.3 (asymmetric launch tokens), LiveKit Egress (export to the customer's storage).

## Contract 1: exam settings (registry → IDE)

In `@yukibana/config` (`packages/config/src/exam.ts`), MIT. The version constant is renamed so it does not clash with `SCHEMA_VERSION` from `common.ts`.

```ts
export const EXAM_SETTINGS_VERSION = 1;

export const examSettingsSchema = z.object({
    version: z.literal(EXAM_SETTINGS_VERSION),
    examId: z.uuid(),
    projectId: projectIdSchema,
    title: z.string(),
    revision: z.int().nonnegative(),     // bumps on any change to this student's settings
    serverTime: z.iso.datetime(),        // the IDE's countdown corrects the laptop's clock with it
    refreshAfterSec: z.int().positive(), // how often the IDE refetches
    timings: z.object({                  // this student's, extra time included
        start: z.iso.datetime(),
        deadline: z.iso.datetime(),
        closesAt: z.iso.datetime(),      // submissions refused after; an exam always closes
    }),
    submission: z.object({
        autoSubmit: z.boolean(),
        warnBeforeSec: z.array(z.int().positive()), // e.g. [900, 300, 60]
    }),
    telemetry: z
        .object({
            websocketURL: z.url({ protocol: /^wss?$/ }), // the exam session's student endpoint
            token: z.string(),                           // student JWT
            expiresAt: z.iso.datetime(),                 // refetch the settings before this
        })
        .nullable(),
});
```

- The block `telemetry` being non-null is the only switch; the consent dialog opens when it is.
- The IDE stores the settings outside the workspace (the student can edit the workspace), and refetches them when the project opens and every `refreshAfterSec`. Polling the registry is how delays and extensions reach the IDE, with or without telemetry.

## Contract 2: collector management API (registry → collector)

Published with the telemetry protocol (`@yukibana/telemetry-protocol`, namespace `ExamSessionApi`). Times are milliseconds since the epoch, as `Envelope.ts`.

```ts
export namespace ExamSessionApi {
    export interface Student {
        id: string;         // = the student JWT's `sub`
        name: string;
        deadline?: number;  // this student's, extra time included (dashboard display)
        closesAt?: number;
    }

    export interface CreateRequest {
        externalId: string;    // the backend's exam id; POST is idempotent on (tenant, externalId)
        title: string;
        students: Student[];
        publicKey: JsonWebKey; // Ed25519 (`kty: OKP`, `crv: Ed25519`, `alg: EdDSA`); only EdDSA is accepted
        startTime: number;
        endTime: number;       // latest closesAt of all students + margin
    }

    export interface CreateResponse {
        id: string;            // exam session id
        websocketURL: string;  // wss://…/ws/student/<id>
        dashboardURL: string;  // https://…/sessions/<id>/, opened with #token=<launch JWT>
        expiresAt: number;     // deleted automatically after this unless deleted earlier
    }

    export interface EditRequest {
        title?: string;
        students?: Student[];  // replaces the list; a removed student is disconnected
        startTime?: number;
        endTime?: number;      // until the session has ended; <= now ends it now
    }

    export interface Status {
        state: 'scheduled' | 'open' | 'ended' | 'archived';
        connected: number;     // students with a live connection
        expected: number;      // students in the roster
        expiresAt: number;
        archive?: { size: number; sha256: string };
    }
}
```

| Route | Body → answer |
| --- | --- |
| `POST /api/v1/sessions` | `CreateRequest` → `CreateResponse` (same answer for the same `externalId`) |
| `GET /api/v1/sessions/:id` | → `Status` |
| `PATCH /api/v1/sessions/:id` | `EditRequest` → `Status` |
| `GET /api/v1/sessions/:id/archive` | → the archive (`application/gzip`), once `state` is `archived` |
| `POST /api/v1/sessions/:id/export` | `{ uploadUrl }` → 202; pushes the archive to long-term storage (later) |
| `DELETE /api/v1/sessions/:id` | deletes the session and its journals |

- **Tenancy.** The proxy checks the API key and adds a tenant header (removing any such header from the incoming request). The collector records the tenant on `POST` and answers 404 for any other tenant's session. Without a proxy (development), the collector maps API keys to tenants itself, behind the same `tenantOf(request)` function.
- **States.** `scheduled` before `startTime`; `open` from `startTime` to `endTime`; `ended` once `endTime` passed (all connections closed with the "ended" close code, new ones refused); `archived` once the archive is built (right after `ended`).
- **Retention.** A session is deleted at `expiresAt` (default: 30 days after `endTime`) or on `DELETE`.

## Contract 3: JWTs (signed by the registry, checked by the collector)

Signed with EdDSA (Ed25519). The registry's private key is a Worker secret (`EXAM_SIGNING_KEY`, a JWK with a `kid`); its public key goes into every `CreateRequest`.

| Token | Claims | Use |
| --- | --- | --- |
| Student | `iss`, `sub` (student id), `aud` (exam session id), `iat`, `nbf` (start − a few minutes), `exp` (`closesAt` + margin) | `Authorization: Bearer` on the student WebSocket upgrade. Never in the URL (proxies log query strings). |
| Launch | `iss`, `sub` (staff user id), `name`, `aud` (exam session id), `role: "staff"`, `iat`, `exp` (+60 s), `jti` | Opened as `dashboardURL#token=…`; the dashboard posts it once to the collector, which sets its own session cookie. |

The collector:

- accepts only `alg: EdDSA`, and only the key of the exam session named by `aud`;
- for a student token: requires `sub` in the roster and `aud` equal to the session in the URL; takes the student's identity from `sub` (the `Hello`'s `studentId` must match it, or be dropped);
- for a launch token: accepts each `jti` once, then issues a cookie (`__Host-`, `HttpOnly`, `Secure`, `SameSite=Lax`) that grants that exam session's dashboard and teacher WebSocket. Who counts as staff is decided by the registry at each launch.

A shared student token lets someone in as that student; the existing "superseded" handling makes it visible as a takeover or a second window.

## Close codes

`Superseded` (4000), `BadHello` (4400), `Unauthorized` (4401), `Forbidden` (4403) exist. Add `SessionEnded` (4410): the exam session is over; the IDE stops and does not retry. Today unknown codes land in the IDE's retry branch.

## Registry model

```text
project ──< exam ──< exam_participant
   │          │
   │          └── pinned release, its own dates, settings, state, collector references
   └── its own window (null = hidden as an exercise)
submission.exam_id, submission.trigger
```

- **`exam`**: `exam_id`, `project_id`, `title`; `release_id` (pinned when armed; a push during the exam or a release for next year's exercise never changes what students download; a resit can pin a newer one); `start`, `deadline`, `closes_at` (all required); `telemetry` (bool), `auto_submit` (bool), `warn_before` (seconds); state `armed_at`, `closed_at`; from the collector `session_ref`, `websocket_url`, `dashboard_url`; later `archive_key`, `archive_sha256`; `created_by`, `created_at`.
- **`exam_participant`**: `(exam_id, user_id, extra_time interval)`. Filled with every student of the edition on creation; staff can remove some (two sittings of one class) or add extra time. A student is in at most one exam of a project whose window overlaps.
- **`submission`**: `exam_id` (nullable), `trigger` (`manual` | `auto`).
- Only teacher actions are stored (`armed_at`, `closed_at`). "Upcoming", "running", "ended" follow from the time, as lateness already does.
- Functions: `app.exam_window_for(exam, user)` (a student's own times); `project_open`, `current_starter`, `can_submit`, `deadline_of` extended with "or the student is a participant of a running, armed exam of this project", the exam taking precedence; during an exam `current_starter` returns the pinned release and `app.submit` stamps `exam_id` itself. Writes (`app.create_exam`, `app.edit_exam`, `app.arm_exam`, `app.close_exam`, participants) are `security definer`, staff only, with an audit row each.
- Students read their own exam through a `security definer` function; the `exam` row (collector references, settings) is readable by staff only.
- A project used only as an exam leaves its own window empty: students see it only through the exam.

The IDE's starter download and submission routes do not change: `/api/projects/:id/starter` and `/api/projects/:id/submissions` follow the exam through the functions above. The new IDE-facing routes are `GET /api/exams` (the student's upcoming and running exams) and `GET /api/exams/:id/settings` (bearer only: a cookie never yields a telemetry token).

## Flows

**Setup.** Staff create an exam from a project's Exams tab: title, start, deadline, close, telemetry on/off, auto-submit. Participants default to the edition's students.

**Arming** (before the start). The registry pins the release. With telemetry, it calls `POST /api/v1/sessions` with the roster (ids and names only), its public key, the times and the title, and stores `session_ref`, `websocket_url`, `dashboard_url`. Arming is idempotent. Until an exam is armed, participants see "waiting for the teacher" from the start time on, and staff see a warning.

**Changes.** Any change to dates, extra time or participants bumps the affected students' `revision` and, with telemetry, sends `PATCH` (times, roster).

**Start.** Participants see the exam listed as upcoming before the start (title, times), and can download only from the start. The IDE fetches the settings, downloads the starter, stores the settings, shows the exam banner and, with telemetry, asks for consent and connects.

**Deadline.** Warnings at each `warnBeforeSec`; at the student's deadline the IDE snapshots the project and submits it (`trigger: auto`), retrying while offline. The registry's time decides; `closes_at` (default `deadline + 5 min`) gives a slow upload room.

**End.** At `endTime` the collector closes every connection with 4410, refuses new ones, and builds the archive. A student offline at the end shows as a gap (last acknowledged sequence number per student session in the manifest).

**Close** (staff). Marks the exam closed. Later: fetch the archive into the registry's bucket (`exams/<exam>/archive.tar.gz`, hash recorded), then `DELETE` on the collector; later still, export straight to long-term storage with a presigned URL given at export time (never at arming: it would have to outlive the exam).

**Dashboard.** "Open dashboard" on the exam page is a form: the registry mints a launch token for the staff member and redirects to `dashboardURL#token=…`.

## Archive format (public, defined before replay exists)

`manifest.json` (exam session id, external id, title, times, roster, protocol version, per file SHA-256, per student session the last acknowledged seq and connection intervals), `meta.json` per student session, and `entries.jsonl` per student session (envelopes exactly as received, with `recvTs`), as the collector's journal already stores them.
