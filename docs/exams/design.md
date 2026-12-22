# Exam system: design

Dec 17, 2026 · registry (`cloud/`), IDE (`ide/`), shared packages (`packages/`), telemetry server (closed repository). The implementation plan is `claude/Exam system plan.md`.

## Goal

A teacher makes an assignment (project) an exam. The exam's dates are the project's own window; it adds participants, settings and a state. Students get settings made for them; the IDE downloads the assignment as usual, applies the exam settings and, when the exam has telemetry, connects to the telemetry server. Yukibana works fully without the telemetry server.

## Glossary

The words below are used the same way in the registry, the IDE and the telemetry server. "Session" alone is ambiguous: the hub protocol already uses `sessionId` for one student's IDE session.

| Word | Meaning |
| --- | --- |
| **Exam** (registry) | A project sat as an exam: its participants, settings and state. A project has at most one, identified by the project's id; its title and its dates (start, deadline, close) are the project's. |
| **Exam session** (telemetry server) | What the telemetry server holds for one exam: roster, public key, times, journals. Created when the exam is marked ready. |
| **Student session** (telemetry server) | One IDE connection's resumable journal, as in the hub protocol today (`Hello.sessionId`, `Welcome.sessionId`). An exam session holds many. |
| **Collector** | The telemetry server: management API, student and teacher WebSockets, dashboard. |
| **Tenant** | An institution using the collector, identified by its API key. |

## Decisions

| # | Decision |
| --- | --- |
| 1 | A project has at most one exam (1 : 0..1), an extension of the project keyed by it; the exam's dates are the project's window. A resit is another project (duplicate it). Later an exam becomes a kind of project. (Decided 2026-12-18; until then an exam was separate from its project, with several per project: plan, R7.) |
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
    projectId: projectIdSchema,          // the project sat as the exam, and so the exam's id
    title: z.string(),                   // the project's title
    revision: z.int().nonnegative(),     // bumps on any change to this student's settings
    serverTime: z.iso.datetime(),        // the IDE's countdown corrects the laptop's clock with it
    refreshAfterSec: z.int().positive(), // how often the IDE refetches
    timings: z.object({                  // this student's, extra time included
        start: z.iso.datetime(),
        deadline: z.iso.datetime(),
        closesAt: z.iso.datetime(),      // submissions refused after; an exam always closes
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

- Served by `GET /api/projects/:id/exam/settings`. There is no `examId`: a project has at most one exam, so `projectId` names it. Nothing was released with an `examId`, so the version stays 1; an older file that still has one parses, and the field is dropped.
- No submission settings: whether the IDE warns before the deadline and submits at it is each person's own IDE setting, not the exam's (decided 2026-12-22). A `submission` block was removed before any IDE read it, so the version stays 1 for this too, and one sent anyway is dropped.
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
        externalId: string;    // the backend's exam id (the registry's: the project's id); POST is idempotent on (tenant, externalId)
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
project ──○ exam ──< exam_participant
   │          │
   │          └── pinned release, settings, state, collector references
   └── its window (available_after, deadline, closes_at) = the exam's start, deadline, close; its title = the exam's
submission.trigger
```

- **`exam`**, keyed by `project_id` (no id, title or dates of its own): `release_id` (pinned when the exam is marked ready; a push during the exam never changes what students download); `telemetry` (bool; automatic submission and warnings are each person's IDE settings, not the exam's); state `ready_at`, `closed_at`; `revision`; from the collector `session_ref`, `websocket_url`, `dashboard_url`; later `archive_key`, `archive_sha256`; `created_by`, `created_at`. When exams become a kind of project, these columns move into `project`.
- **`exam_participant`**: `(project_id, user_id)`, `extra_time`, `start_shift`, `revision`. Filled with every student of the edition when the project is made an exam; staff remove some, add extra time (on the deadline and the close), or shift one student's whole window (start, deadline and close; open decision 9).
- **`submission.trigger`** (`manual` | `auto`). A submission to a project that has an exam is a submission to that exam; nothing is stamped.
- An exam always has its three dates, in order: making a project an exam writes them into its window, and a trigger on `project` refuses a missing date or a wrong order, and any move once the exam is closed, whichever way the dates change (the Exam tab or the project's own Settings form); every move bumps every participant's revision.
- Only teacher actions are stored (`ready_at`, `closed_at`). "Upcoming", "running", "ended" follow from the time, as lateness already does.
- Functions: `app.exam_window_for(project, user)` (a student's own times: the project's window moved by their shift, plus their extra time on the deadline and close); `app.running_exam(project)`. For a project with an exam, `project_open`, `can_submit`, `current_starter`, `current_release`, `release_starter`, `deadline_of` and `submit_refusal` follow the exam's rule only: a student sees, downloads and submits as a participant of the ready, not closed exam, within their own window, and downloads the pinned release. The project's plain window rule no longer applies to them. For any other project nothing changes. Writes (`app.create_exam`, `app.edit_exam`, `app.mark_exam_ready`, `app.close_exam`, `app.delete_exam`, participants) take the project's id, are `security definer`, staff only, with an audit row each.
- Students read their own exam through a `security definer` function; the `exam` row (collector references, settings) is readable by staff only.

The IDE's starter download and submission routes do not change: `/api/projects/:id/starter` and `/api/projects/:id/submissions` follow the exam through the functions above. The new IDE-facing routes are `GET /api/exams` (the student's upcoming and running exams, each by its project's id) and `GET /api/projects/:id/exam/settings` (bearer only: a cookie never yields a telemetry token).

## Flows

**Setup.** Staff make a project an exam from its Exam tab ("Make this an exam"), or with "This is an exam" on New project: start, deadline and close (the project's own dates, all three required), telemetry on/off, auto-submit, warnings. Participants default to the edition's students.

**Mark ready** (staff, before the start). The registry pins the release. With telemetry, it calls `POST /api/v1/sessions` with the roster (ids and names only), its public key, the times and the title, and stores `session_ref`, `websocket_url`, `dashboard_url`. Marking it ready is idempotent. Until an exam is ready, participants see "waiting for the teacher" from the start time on, and staff see a warning.

**Changes.** Any change to the dates (from the Exam tab or the project's Settings), extra time, start shifts or participants bumps the affected students' `revision` and, with telemetry, sends `PATCH` (times, roster). Once the exam is closed its dates no longer change.

**Start.** Participants see the exam listed as upcoming before the start (title, times), and can download only from the start. The IDE fetches the settings, downloads the starter, stores the settings, shows the exam banner and, with telemetry, asks for consent and connects.

**Deadline.** As the student's own IDE settings say: warnings before their deadline, and at it the IDE snapshots the project and submits it (`trigger: auto`), retrying while offline. The registry's time decides; `closes_at` (default `deadline + 5 min`) gives a slow upload room.

**End.** At `endTime` the collector closes every connection with 4410, refuses new ones, and builds the archive. A student offline at the end shows as a gap (last acknowledged sequence number per student session in the manifest).

**Close** (staff). Marks the exam closed, and fixes the project's dates. Later: fetch the archive into the registry's bucket (`exams/<project>/archive.tar.gz`, hash recorded), then `DELETE` on the collector; later still, export straight to long-term storage with a presigned URL given at export time (never when it is marked ready: it would have to outlive the exam).

**Dashboard.** "Open dashboard" on the project's Exam tab is a form: the registry mints a launch token for the staff member and redirects to `dashboardURL#token=…`.

## Archive format (public, defined before replay exists)

`manifest.json` (exam session id, external id, title, times, roster, protocol version, per file SHA-256, per student session the last acknowledged seq and connection intervals), `meta.json` per student session, and `entries.jsonl` per student session (envelopes exactly as received, with `recvTs`), as the collector's journal already stores them.
