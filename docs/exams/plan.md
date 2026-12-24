# Exam system: implementation plan

Dec 17, 2026 · replaces the plan of Dec 16. The design (glossary, contracts, model, flows) is `claude/Exam system design.md`; this plan refers to it rather than repeating it.

## Order and why

1. **Registry exam setup first** (phase 1), before the change to how projects are stored lands. It is the part that touches the tables being reworked, so it should be settled and merged while they are still known, and carried through the storage change by its author rather than designed around a moving target. It delivers exams without telemetry, useful on their own.
2. **Collector multi-session** (phase 2) can run in parallel, in the closed repository, once phase 0 has fixed the contracts.
3. **Integration** (phase 3): marking an exam ready provisions an exam session, the IDE connects, staff open the dashboard.
4. **Archive into the registry** (phase 4) and **long-term storage** (phase 5) come late. Until then staff download the archive from the dashboard.
5. Out of scope: the analysis server, replay.

```text
Phase 0  C0 contracts                                         (small, blocks everything)
Phase 1  R1 database   R2 registry server + API   R3 registry pages   I1 IDE exam mode
Phase 2  T1 sessions + storage   T2 management API   T3 student auth   T4 dashboard per session
         T5 end of session + archive   T6 simulator + isolation tests
Phase 3  R4 provisioning + tokens   I2 IDE telemetry   E1 end-to-end run
Phase 4  R5 close: archive into the registry
Phase 5  R6 export to long-term storage          Later: analysis server, replay, late-but-close
```

## Coordination with the project storage change

- Check with the colleague which lands first. If the exam lands first, the storage change carries `exam` along: exam rows are keyed by project (`exam.project_id` is the primary key, `exam_participant` is keyed by `(project_id, user_id)`, R7), so the storage change carries them along by key: `project_id` follows the `project → assignment` rename (`docs/platform/plan.md`, phase 8), and `exam.release_id` follows releases when they move to the source repository. The exam's dates and title are the project's own, so they move with it and need nothing of their own.
- Keep everything that knows how a starter is found inside `app.current_starter` and `app.exam_window_for`, so the storage change edits two functions, not the routes. Later exams become a kind of project; folding `exam` into `project` is then a matter of moving its columns.
- The pgTAP tests of R1 are the contract the storage change must keep green.

## Transition rules

While the telemetry workflow changes, the IDE, the registry and the collector will not all be at the same stage. These rules keep every intermediate state working.

- **Live telemetry v2 never shipped** (the IDE connects to a hard-coded `ws://localhost:5432/ws/student`), so there is no compatibility to keep between today's IDE and the new collector. What must be kept is the ability to test it: a development-only exam settings file (`YUKIBANA_EXAM_SETTINGS=<path>`, I1) and the T6 script that creates a collector session and writes such a file with a valid token. With them, I2 is built against the real collector before R4 exists.
- **A shared package and its users change in the same pull request**, so `pnpm typecheck` catches what is left behind. The zod source and the generated JSON schemas (`yukibana_student.schema.json`, `yukibana_teacher.schema.json`) change in the same commit.
- **Removing `liveTypingStats` breaks no file.** The schemas are plain `z.object`s, which drop unknown keys: a `yukibana.json` already published keeps parsing, and an older IDE reading a newer file gets the default (`false`). The flag's only reader is `yukibana-typing-tracker.ts`, the old usage telemetry (Theia's `TelemetryService`, the server's `/telemetry` route), not live v2: decide about the tracker in C0, and tell any teacher who relies on it.
- **The registry deploys on every merge to `main`, and released IDEs and CLIs use it.** API changes are additive only; the starter and submission routes keep their shape (the database functions follow the exam). An older IDE can download and submit an exam, without the banner, the warnings, automatic submission or telemetry. So the exam UI stays behind `EXAMS_ENABLED` until an IDE release supports exams. The student view no longer states the minimum IDE version (removed 2026-12-23): exams are switched on only once that IDE is out, so the line told students nothing they could act on.
- **Migrations only add** (`cloud/CLAUDE.md`); a removal takes two deploys. This matters again when the project storage change lands.
- **The collector pins the protocol package** (a pnpm override in its `pnpm-workspace.yaml`, to one commit of this repository's `packages/telemetry-protocol`), so its version is independent of the IDE's. The management API is versioned (`/api/v1`). During the switch, the collector accepts a `Hello` whose `studentId` is missing or equal to the token's `sub`.
- **Before I2**, find what calls `LiveTelemetryService.start()` today: sources start unconditionally and `LiveTelemetryPolicy` is empty, so live telemetry must not start by accident in some build in the meantime.

## Phase 0: contracts (small)

**C0.** Everything in the design doc's three contracts, as code:

- `packages/config/src/exam.ts`: `examSettingsSchema`, `EXAM_SETTINGS_VERSION`, exported from `index.ts`. Remove `telemetry.liveTypingStats` from `ide.ts`, regenerate `yukibana_student.schema.json` and `yukibana_teacher.schema.json`, and update `docs/cloud/yukibana-json.md`. Decide about `yukibana-typing-tracker.ts`, the flag's only reader (old usage telemetry, not live v2): remove it, or keep it under another switch.
- `packages/telemetry-protocol`: `ExamSessionApi` (management API types), the JWT claim types (`StudentClaims`, `LaunchClaims`), `CloseCode.SessionEnded = 4410`, the archive manifest type.
- Done when: both packages build, the registry, the IDE and the collector compile against them.

## Phase 1: registry exam setup (priority)

### R1. Database (large) · done, rewritten by R7

One migration, `20261217090000_exams.sql` (house rules: comments say why, `lock_timeout`/`statement_timeout`, squawk-clean). As rewritten by R7 (one exam per project):

- Tables `exam`, keyed by `project_id` (no id, title or dates of its own), and `exam_participant`, keyed by `(project_id, user_id)` with `extra_time` and `start_shift` (R3b); `submission.trigger`. Columns for the collector (`session_ref`, `websocket_url`, `dashboard_url`) and the archive (`archive_key`, `archive_sha256`) are added now, unused until phases 3 and 4, so phase 3 needs no migration of its own.
- Functions, all by project id: `app.exam_window_for` (the project's window, moved by the student's shift, plus their extra time), `app.running_exam`, `app.create_exam` (writes the dates into the project's window and fills participants with the edition's students), `app.edit_exam`, `app.set_participant` / `app.remove_participant`, `app.mark_exam_ready` (pins the newest release, refuses without one), `app.close_exam`, `app.delete_exam` (back to an ordinary project, while not ready), `app.my_exams` (a student's upcoming and running exams), `app.exam_settings_for` (what the settings endpoint returns, minus the token).
- For a project with an exam, `project_open`, `can_submit`, `current_starter`, `current_release`, `release_starter`, `deadline_of` and `submit_refusal` follow the exam's rule only; for any other project they are unchanged. The submission write records `trigger`.
- A trigger on `project` (`project_exam_dates`) keeps the dates an exam's whichever way they change: refused once closed, all three required and in order, every participant's revision bumped.
- Policies: staff read `exam` and `exam_participant` of their editions; students read nothing directly.
- Realtime: triggers on `exam` and `exam_participant` broadcast on the edition's topics, like `live_signals`, so open pages refresh.
- pgTAP, written as negatives:
  - a non-participant cannot see the exam or download its starter;
  - a participant cannot download before their start, nor before the exam is ready;
  - a student cannot read another student's extra time, nor the `exam` row;
  - a participant submitting after their own `closes_at` is refused while a classmate with extra time is accepted;
  - during an exam the starter is the pinned release even after a newer one is published;
  - an assistant can create, mark ready and close; a student cannot;
  - (R7) a second exam on a project is refused; a non-participant cannot see an exam project while its window is open; a participant cannot see it before it is ready; nobody downloads or submits outside their own window, even inside the project's; an exam project's dates cannot move once it is closed, and moving them bumps every participant's revision.
- Done when: `test:db` passes from an empty database.

### R2. Registry server and API (medium)

- `lib/server/exams.ts`: reads and writes through the functions above, inside `asUser`.
- `GET /api/exams`: the caller's upcoming and running exams.
- `GET /api/projects/:id/exam/settings` (R7; was `GET /api/exams/:id/settings`): `requireBearer`; builds the `ExamSettings` for the caller (`serverTime`, `revision`, own timings); `telemetry: null` until phase 3.
- `decodeProject` in the client gains an optional `exam` hint (title, start) so the IDE's project list can show it.
- The submission route accepts `trigger=auto` (query parameter) and passes it to the database; anything else is `manual`.
- `EXAMS_ENABLED`, read in `configOf`: off, the exam routes answer 404 and no exam UI shows.
- Integration tests (`tests/integration/exams.test.ts`): staff create, edit, mark ready; a student's settings reflect extra time; submissions are stamped.

### R3. Registry pages (large)

Done, then reshaped by R7: the exam pages below became the **Exam** tab of the project page, and the project's own submissions (on its Overview) took the place of the exam's Submissions tab. What follows is the plan as it was written.

Follows the existing patterns: tabs via `Tabs.svelte`, writes as same-origin form actions, `InlineEdit`, `Confirm`, times in the viewer's zone (`wall-time.ts`).

- **Project page** (`editions/[edition]/projects/[project]`): a new **Exams** tab for staff (count in the tab), listing sittings with title, start, deadline, close, participants, and a status chip (draft, ready, running, ended, closed). A **New exam** button.
- **New exam** (`…/projects/[project]/exams/new`): title, start, deadline, close (default deadline + 5 min), auto-submit and warnings (default on, 15/5/1 min), proctoring on/off (shown only when a collector is configured; phase 3).
- **Exam page** (`…/projects/[project]/exams/[exam]`), tabs:
  - *Overview*: a status line (upcoming in 2 h / running / ended / closed), the dates, big **Mark ready** and **Close** buttons (`Confirm`), **Start now** and **Delay by…** shortcuts that shift the dates, the pinned release, a warning while not ready close to the start. Phase 3 adds the proctoring status and **Open dashboard**.
  - *Participants*: the edition's students with a checkbox each, extra time per student (minutes), each student's own deadline shown.
  - *Submissions*: the existing `HandInsTable`, filtered by `exam_id`, with the auto/manual mark and lateness against each student's own deadline.
  - *Settings*: edit title, dates, auto-submit, warnings; delete while not ready.
- **Edition page** (`StaffProjects.svelte`): a chip on projects with an upcoming or running exam.
- **Students** (`StudentProjects.svelte` and the project page's student view): an **Exams** section above projects: "Exam · starts at 14:00" with a countdown, then "Running · until 16:00 (your deadline)" with an **Open in Yukibana** link (the `yukibana://` handler) and a download button; "Waiting for the teacher" when not ready at the start.
- Everything above shows only with `EXAMS_ENABLED`.
- Done when: an exam can be created, marked ready, run and closed from the pages; `svelte-check` passes; the sibling-subdomain test (`sibling.test.ts`) still passes over the new routes.

### R3b. Per-student start (medium) · done, folded into R1 by R7

Done as part of R7: R1's migration had not been deployed, so instead of a migration of its own the start shift was folded into it (`exam_participant.start_shift`, `app.exam_window_for`, `app.set_participant` with a fourth argument), with its pgTAP negatives; `setParticipant` takes the shift, and the Participants section of the Exam tab has a start-shift column, the status reading the earliest start and the latest close. What follows is the plan as it was written.

Asked for while testing R3: staff move one student's start, as they already move their deadline with extra time (a student who sits in another room, arrives later, or starts early with a support arrangement). Not in the design's model, so it needs the database; the pages are the small part.

- **Database** (one new migration; R1's is pushed and stays as it is): `exam_participant.start_shift interval not null default '0'`; `app.exam_window_for` adds it to the start, and to the deadline and close as well under the default of open decision 9. Every question about a student's times already goes through `app.exam_window_for` (`running_exam`, `my_exams`, `exam_settings_for`, `submit_refusal`, `exam_overlaps`), so nothing else changes how it decides. `app.set_participant` takes the shift (a new signature: the three-argument one is dropped, as R1 dropped the old `project_open`, so that no call is ambiguous), audits it, and bumps the student's revision.
- **pgTAP**, as negatives: a shifted student cannot download before their own start while a classmate can; a student cannot read another's shift; a shift that makes two exams of a project overlap is refused.
- **R2**: `setParticipant` takes the shift; the settings endpoint needs nothing (its `timings.start` is already the student's own).
- **R3 pages**: a start column on the Participants tab next to extra time; the exam's status and "last close" read the earliest start and the latest close across participants rather than the exam's own times; "Start now" and "Delay by…" keep shifting the exam's times, so every student's moves with them.
- **R4 follows it**: the collector session's `startTime` becomes the earliest student start (its `endTime` is already the latest `closesAt` plus the margin). The roster's per-student times are display only, so contract 2 does not change.
- Done when: a shifted student sees their own start in the student view and in the settings, the countdown and the download follow it, and `test:db` and the integration suite pass.

### R7. One exam per project (medium) · done

**What changed.** Decision 1 of the design changed on 2026-12-18: a project has at most one exam (1 : 0..1), and the exam uses the project's own window as its dates. R1–R3 had been built with several exams per project, each with its own id, title and dates. They were pushed to a branch but never merged or deployed, and no database outside development had run R1's migration, so it was rewritten in place rather than followed by a migration that undoes it (`cloud/CLAUDE.md`'s rule that a migration is never edited is about deployed ones). Whoever ran it locally resets with `pnpm --filter @yukibana/cloud-db reset`.

**Why.** Exams will become a kind of project. A table keyed by its project, with no dates or title of its own, is a set of columns waiting to move into `project`; several sittings with their own dates would have had to become several projects anyway. It also removed the overlap check, which existed only so a student could not sit two sittings of one project at once, and the precedence rules between an exam's window and the project's.

**What it took.**
- Database: R1's migration rewritten (R1 above), with R3b's start shift folded in, and a trigger so the project's own Settings form moves an exam's dates under the exam's rules. For a project with an exam, students see, download and submit only through the exam: without that, every student of the edition saw an exam project as soon as its window opened, ready or not, participant or not.
- Contract 1 (`@yukibana/config`): `examId` removed, version still 1 (nothing was released with it); `projectId` names the exam, `title` is the project's.
- Worker: `GET /api/projects/:id/exam/settings` replaces `GET /api/exams/:id/settings`; `GET /api/exams` keeps its path, its items name the project, not an exam. `ExamId` is gone; `lib/server/exams.ts` takes a `ProjectId` everywhere.
- Client: `getExamSettings(projectId)`; `Exam` and `ExamHint` have no `examId`.
- Pages: the project's Exams tab became an **Exam** tab, shown only for a project that is an exam: the status (with the locked-in release), Mark ready in a banner, Close, Start now, Delay by…, and a participants summary that opens a view of its own (extra time, start shift). No exam settings: the dates are the project's, and auto-submit and warnings are the IDE's. Its submissions are the project's own, on the Overview tab, with the auto/manual mark and lateness against each student's own deadline. The exam pages (`…/exams/new`, `…/exams/[exam]`) are gone. The project's Dates and Settings show and edit the exam's dates, read-only once it is closed; "Make this an exam" is a button on Settings, under the dates it takes as saved (a close left empty becomes the deadline plus five minutes), so an ordinary project has no Exam tab and no second set of date fields. New project has "This is an exam". The edition's project lists link exams to their project page.
- The collector's `externalId` for an exam is the project's id.
- Automatic submission and the warnings before the deadline are no longer the exam's (decided 2026-12-22): they become each person's own settings in the IDE (I1). The pages no longer ask for them, and the exam settings no longer carry them: the `submission` block is gone from `examSettingsSchema` (`@yukibana/config`), the registry's answer and the client's decoder, with the version unchanged since no IDE had read it. The database no longer stores them either: `exam.auto_submit` and `exam.warn_before` are gone, with their parameters of `app.create_exam` and `app.edit_exam`, removed from the exams migration itself since it had not been pushed.

### I1. IDE exam mode, without telemetry (medium)

- `packages/client`: `getExams()`, `getExamSettings(projectId)` with decoders; `CloudService.getExamSettings`. (R7 changed it from an exam id to the project's: I1 switches in the same pull request or right after.)
- An exam settings store in the IDE's own storage, keyed by project, never in the workspace; refetched on open and every `refreshAfterSec`.
- A development-only override: `YUKIBANA_EXAM_SETTINGS=<path>` loads exam settings from a file instead of the registry, so I1 and I2 can be built before R2 and R4.
- Opening an exam: the welcome page and the `yukibana://` link list running exams; downloading uses the existing starter path.
- An exam banner: title, countdown corrected with `serverTime`, the student's own deadline; warnings before it, at the times the person chose in their IDE settings.
- Automatic submission at the deadline, when the person's IDE setting says so, through the existing submission service, marked `auto`, retried while offline; after it, the editor follows open decision 1.
- Both are user settings of the IDE (decided 2026-12-22), not the exam's: the exam settings carry none (R7).
- Done when: a student runs a whole exam from the IDE against a local registry, including an extension made while the exam runs.

## Phase 2: collector multi-session (closed repository, parallel to phase 1)

Starting point: one Express server serving the dashboard's static files and a WebSocket hub for students and teachers, with one global session. The hub internals from the live telemetry v2 plan (`LiveHub`, student and teacher endpoints, `SessionRegistry`, `JournalStore`, `Purger`) are reused inside each exam session.

### T1. Exam sessions and storage (large) · done

- `ExamSessionManager`: a map from exam session id to an `ExamSession`, each wrapping today's hub state (student sessions, `SessionState`, `SessionStats`, teacher watchers). Nothing global is left: every lookup goes through the exam session.
- Routing on one HTTP server: `/ws/student/:examSessionId`, `/ws/teacher/:examSessionId`, `/sessions/:examSessionId/` (dashboard), `/api/v1/…` (management).
- Storage: `journal/<tenant>/<examSessionId>/session.json` (tenant, external id, title, roster, public key, times, state) and `…/<studentSessionId>/{meta.json,entries.jsonl}` per student session. On start-up the manager reloads every session not yet deleted and re-arms its timers.
- A scheduler per session: open at `startTime`, end at `endTime`, delete at `expiresAt`.
- Done when: two exam sessions run side by side, and a restart restores both.

### T2. Management API (medium) · done

- The routes and types of the design's contract 2, validated at the boundary.
- `tenantOf(request)`: from the proxy's header in production, from a local key-to-tenant map in development; every route answers 404 for another tenant's session.
- `POST` idempotent on `(tenant, externalId)`; `PATCH` replaces the roster (disconnecting removed students) and moves times (resetting timers); `GET` status.
- Done when: unit tests cover idempotency, cross-tenant 404s, a roster change disconnecting a student, `endTime` in the past ending the session.
- As built: `tenantOf` reads `TENANT_HEADER` (the header the proxy sets) in production, or maps `API_KEYS` (`key=tenant,…`, sent as `Authorization: Bearer <key>`) in development; the collector refuses to start with both, and refuses every call with neither. A call without a tenant answers 401. Only an Ed25519 key is accepted at `POST` (400 otherwise). After the end, a `PATCH` may change only the title (409 otherwise). Once ended, `Status.connected` is 0, even while the last sockets finish closing.

### T3. Student authentication (medium) · done

- On the upgrade: `Authorization: Bearer`, EdDSA only, key of the session in the URL, `aud` equal to it, `sub` in the roster, `nbf`/`exp`. Refuse with 401/403 before accepting, or close with 4401/4403.
- Identity from `sub`; a `Hello` whose `studentId` differs is refused. Resume (`Hello.sessionId`) only within the same exam session and the same `sub`.
- Done when: tests cover a token for session A used on B, an `HS256` token made with the public key, an expired token, a student not in the roster.
- As built: the collector opens the socket, then closes a refused one with 4401 (no valid token) or 4403 (a valid token that does not open this session, or a `Hello` naming another student). It never answers the upgrade with an HTTP 401 or 403, so the IDE always gets a close code it handles rather than a status it cannot tell from a proxy's. Once the session has ended, every socket gets 4410, token or not, so the IDE stops. `nbf` and `exp` allow 60 s of clock skew. JWTs are checked with `jose`, held to `EdDSA` and to the key of the exam session (never one named by the token); a `crit` header is refused before `jose` reads the token. A token whose `aud` is an array holding the exam session is accepted (open decision 13).
- The token is checked only when the student connects: one that expires during a connection does not close it (open decision 10).

### T4. Dashboard per session (large) · done

- The dashboard served under `/sessions/:examSessionId/`, taking the session from its path; its teacher WebSocket and `GET …/sessions` snapshot scoped to that session (the global `GET /live/sessions` goes).
- Launch: the page reads `#token=`, clears the fragment, posts the token to `POST /sessions/:id/launch`; the collector checks it (EdDSA, `aud`, `role: staff`, `exp`, unused `jti`) and sets a `__Host-` cookie for that session; the teacher WebSocket requires the cookie. A teacher can hold several sessions at once.
- Roster view: every expected student, connected or not ("expected, not connected" is a flag), names from the roster, each student's own deadline, the session's title and times, `ended` shown once over.
- A **Download journals** button (the archive), until phase 4 brings it into the registry.
- Done when: a launch token opens exactly one session; a cookie for A opens nothing of B.
- As built: the cookie is `__Host-exam-<examSessionId>` (`HttpOnly`, `Secure`, `SameSite=Lax`, 12 h, never past `expiresAt`), signed with HMAC-SHA-256 and naming its exam session, so a restart signs no one out. The secret is `DASHBOARD_SECRET`, else one the collector creates in `<JOURNAL_DIR>/.dashboard-secret`; collectors behind one address must share it. A launch token whose `exp` is more than 5 min ahead is refused. Spent `jti`s are kept in memory until they expire, so a restart within a minute of a launch lets that link be used once more. `name` is shown as "Signed in as"; without it, `sub`.
- As built: the page reads `GET /sessions/:id/exam` (title, times, state, roster, viewer; `DashboardExamInfo`) every 30 s and just after the start and the end, and `GET …/live` replaces the planned `GET …/sessions` snapshot. Those routes, `…/archive` and the teacher WebSocket need the cookie (401, or the socket closes with 4401 and the dashboard stops retrying); `POST …/logout` removes it. The teacher upgrade and the launch refuse an `Origin` other than the request's host or `PUBLIC_URL`'s. The static files stay public, so the page can load and read its token.
- As built: "Expected, not connected" needs attention once the exam is open; before, it reads "Not connected yet", after, "Never connected". A connected student removed from the roster is flagged "Not in the roster". `pnpm --filter dashboard dashboard-link -- --session <id>` prints a launch link signed with the development key (`create-exam-session` prints one too), and `teacher-probe.mjs --session <id>` signs in by itself.

### T5. End of session and archive (medium) · done

- At `endTime`: close every student connection with 4410, refuse new ones, then build the archive in the design's format and set `state: archived` with its size and hash.
- `GET …/archive`; `DELETE`; deletion at `expiresAt`.
- The dashboard's side is in place (T4): `GET /sessions/:id/archive` (cookie) answers 409 until the archive exists, and **Download journals** turns on when `Status.archive` is set. T5 sets it and serves the file at that route as well as on the management API.
- `POST …/export { uploadUrl }` is phase 5.
- Done when: the archive's manifest matches the journals, and a student offline at the end appears as a gap.
- As built: the end (4410 to every student socket, and to every new one, before and after a restart), `DELETE` and the deletion at `expiresAt` were already in place from T1 and T2; T5 added the archive. It is built right after the end, as a task of its own (a `PATCH` that ends the session answers `ended`, not waiting for it), then the record gets `state: archived` and `archive: { size, sha256 }`, which `Status.archive` and the dashboard report. A collector stopped between the end and the archive builds it on start-up; a failed build stays `ended` and tries again 5 min later. A `DELETE` during the build waits for it, then removes the folder, archive included.
- As built: the archive is `journal/<tenant>/<examSessionId>/archive.tar.gz`, written to a temporary file and renamed, so there is never half of one. A plain ustar tar, gzipped, with no dependency: `manifest.json` first, then `<studentSessionId>/meta.json` (byte for byte the journal's) and `<studentSessionId>/entries.jsonl`. Files are streamed, never held whole; building it twice gives the same bytes (each file's time is the end).
- As built: each line of `entries.jsonl` is the journal's own line, `{ seq, recvTs, raw }`, where `raw` is the envelope exactly as received. A line torn by a crash is left out, so every line of the archive is an entry. `lastAckedSeq` is the highest `seq` in the file: acknowledgements only ever report what is durable, and the end makes everything received durable. A connection without an end (the collector stopped without closing it) ends where the next one starts, else at the end; none runs past the end. A student in the roster with no student session never connected.
- As built: `GET /api/v1/sessions/:id/archive` (the tenant's own; 404 otherwise) and `GET /sessions/:id/archive` (the dashboard cookie) answer the file as `application/gzip` (`exam-session-<id>.tar.gz`, its SHA-256 also in `X-Archive-SHA256`), and 409 until `archived`.
- Open: the `ArchiveManifest` comment in `@yukibana/telemetry-protocol` says "one `Envelope` per line … with the collector's `recvTs` added", which reads as the envelope with a `recvTs` field merged in; the archive keeps the journal's `{ seq, recvTs, raw }` instead, which keeps the bytes as received. Settle the wording in the package before anyone reads an archive.

### T6. Simulator and isolation tests (medium) · done

- The simulator gains `--session` and signs student tokens with a test key; a script creates sessions through the management API.
- As built: `pnpm --filter dashboard exam-session --project <id>` (`dashboard/scripts/create-exam-session.mjs`) creates an exam session with the simulator's students and one for the IDE, and writes an exam settings file with that student's token for `YUKIBANA_EXAM_SETTINGS` (I2). The IDE uses it only for the project it names. The test key is `.dev/exam-signing-key.json`, created on first use and ignored by git. `fake-students.mjs --session <id>` signs its students' tokens with it.
- Isolation tests: 3 sessions, 2 tenants, 100 students each; no teacher, student, status or archive of one session ever shows anything of another.
- As built: `src/exams/isolation.test.ts`, one collector through its steps. Tenant A holds X and Y, signed with one key (only `aud` tells their tokens apart); tenant B holds Z, with its own key and X's `externalId`. Every student id is in all three rosters, and every file name, text and roster name carries a marker of its exam session: another session's marker, exam session id or student session id found anywhere is a leak. Covered: `POST` idempotent per tenant; another tenant's `GET`, `PATCH`, `DELETE` and archive answer 404 with the body of an unknown id; a token refused on any other session (4403 with the same key, 4401 across tenants); no student session resumed on another exam session, in memory or from disk after a restart; each teacher's socket, `…/live` and `…/exam` hold only its own session, a cookie (or its value under another name) opens nothing else, and `watch`, `open` and `history` of another session's student session answer unknown; a watch speeds up that exam session's IDE only; a roster change disconnects the student there only; one session's end leaves the others open; each archive and journal folder holds only its own student sessions; deleting one leaves the others whole. Removing the tenant check, the `aud` check or the per-session journal folder each makes it fail. No leak was found in T1 to T5.

## Phase 3: integration

### R4. Registry: provisioning and tokens (medium) · done

- Configuration: `TELEMETRY_API_URL`, `TELEMETRY_API_KEY`, `EXAM_SIGNING_KEY` (Ed25519 JWK with `kid`), read in `configOf`; without them, proctoring does not show anywhere.
- `lib/server/exam-token.ts`: pure signing of student and launch tokens, tested as tables. A launch token carries `name` (shown on the dashboard), a fresh `jti`, and `exp` = `iat` + 60 s; the collector refuses one valid for more than 5 min.
- `lib/server/collector.ts`: a `Collector` interface (create, edit, status, archive, delete), an HTTP implementation and an in-memory fake for integration tests, like `Bucket`.
- Marking an exam ready with telemetry: create the exam session, store the references; any later change sends `PATCH`; a failed call is shown on the exam page with a retry.
- `GET /api/projects/:id/exam/settings` fills `telemetry` with the URL and a fresh student token.
- The project's Exam tab: proctoring status from `GET …/sessions/:id` (ready, students connected), **Open dashboard** (form action → launch token → redirect).
- As built: configuration. `configOf` reads the three as `Config.telemetry`, all or none, like the GitHub App: some set and not others, or a key that is not an Ed25519 private JWK with a `kid`, is reported (never quoting the key) and turns proctoring off without taking the site down. `docs/cloud/deploy.md` (step 9) and `.dev.vars.example` say how to set them and make a key (a Node one-liner). Off, nothing shows: no telemetry choice, no Proctoring section, `telemetry: null` in every exam settings; an exam form posting `telemetry=true` anyway makes the exam without it (`withoutProctoring`).
- As built: tokens. `lib/server/exam-token.ts` signs with jose (WebCrypto Ed25519, checked in Vitest and in workerd), header `alg` EdDSA, `kid`, `typ` JWT. The claims are pure functions of their inputs (`studentClaimsOf`, `launchClaimsOf`), tested as tables. Student: `iss` the canonical origin (`siteOrigin`, as CI tokens use), `sub` the user id, `aud` the exam session id as a string (open decision 13), `nbf` their own start − 5 min rounded down, `exp` their own close + 15 min rounded up (their close is capped at the moment staff closed the exam, as in their settings). Launch: `iat` + 60 s and a `crypto.randomUUID()` `jti`. The public JWK sent in every `CreateRequest` is `kty`, `crv`, `x`, `kid`, `alg: EdDSA`, `use: sig`, and never `d`. The settings give no token once its `exp` has passed.
- As built: collector. `lib/server/collector.ts`: `Collector`, `httpCollector` (bearer `TELEMETRY_API_KEY`, 5 s per write, 2 s for a status so a hanging collector holds the Exam tab at most that long; 401, 404 and 409 become `CollectorUnauthorized`, `CollectorNotFound` and `CollectorConflict`, anything else, unreachable or off-contract `CollectorUnavailable`; answers are checked before anything is stored). `withContext` gives `Context.collector` from the configuration as it gives the bucket (null with proctoring off); the integration suite gives a context `tests/integration/fake-collector.ts`, which keeps the collector's idempotent `POST`, whole-roster `PATCH` and 409 after the end. `@yukibana/telemetry-protocol` is now a dependency of `cloud/web`, for the contract 2 and 3 types.
- As built: keeping the collector in step. One function, `syncCollector(ctx, claims, project)` in `lib/server/proctoring.ts`, called by every action after its write has committed: Settings' `update` (title and dates), `markReady`, `closeExam`, `startNow`, `delay`, `include`, `participant`, and Retry (`retryProctoring`). It reads the exam whole (`examSnapshot`, one transaction, as the member of staff) and decides with the pure `lib/proctoring.ts`: no telemetry or not ready, nothing; ready without a session, `POST` (`externalId` the project id, title, roster with each participant's own deadline and close, `startTime` the earliest participant start, `endTime` the latest close + 10 min, open decision 3) and `app.set_exam_session`; with a session, `PATCH` with the whole roster, times and title, or for a closed exam `{ title, endTime: now }` (which ends a session that has not ended); a 409 (the session has ended) is followed by `{ title }` alone. It then records the revision the collector accepted (`app.record_exam_sync`). It never throws: a failure is reported and the write stands. A participant's name is their full name, else GitHub login, else enrolment address.
- As built: database (`20261224090000_exam_proctoring.sql`, a new migration: the exams migration was deployed). `exam.collector_revision`; `app.set_exam_session` (staff, ready with telemetry and not closed, never a second session, audited), `app.record_exam_sync` (staff, never backwards, audited when it moves), `app.open_exam_dashboard` (staff, audited per launch; returns the session, the dashboard and the caller's id and name); `app.exam_settings_for` gains `session_ref` (dropped and created, since a function's columns cannot be added in place), for an exam with telemetry that is ready, so the Worker signs the token without a student reading `exam`; and the title now counts as a change to the exam (`project_exam_dates` fires on it: every participant's revision moves, also after the close, since the title is in their settings and the collector takes a title after its end). pgTAP: `proctoring.test.sql` (a student cannot store a session, record a sync, open the dashboard or read `session_ref`; a participant's settings carry their own exam's session and never another's; a removed one gets none).
- As built: the Exam tab. A Proctoring section where proctoring is configured and the exam has telemetry or is not yet ready (`lib/exams/Proctoring.svelte`): before ready, on or off with a button that switches it (`setProctoring`, through `app.edit_exam` with the dates unchanged), and when on, that the session comes then; ready without a session, "not set up" with Retry; `collector_revision` behind `revision`, "out of date" with Retry; the collector's state and "connected of expected", read in `load` after the database and never failing the page (the collector's sentence instead). **Open dashboard** is a POST form opened in a new tab: `dashboardLaunch` asks `app.open_exam_dashboard`, signs the launch token and answers 303 to `dashboardURL#token=…`, naming the dashboard's origin as SvelteKit requires. The telemetry choice is `lib/exams/ProctoringChoice.svelte` on "Make this an exam" and "This is an exam", only where proctoring is configured; the Proctoring section's switch changes it until the exam is ready, and the database refuses from then on. The switch, Retry and Open dashboard are actions on the project page, so `sibling.test.ts` covers them as it covers the page.
- As built: checked against the collector (its repository at T6) in development mode, `API_KEYS=registry-dev=registry`: marking ready made the exam session with the roster, a change and the close reached it (ended, then archived), a participant's token from the settings opened a student socket (`welcome`), and Open dashboard from the Exam tab signed the teacher in to that session's dashboard with its roster.
- Open: two `syncCollector` calls that cross may reach the collector in the wrong order; the later revision is then recorded while the collector holds the earlier roster, until the next change or Retry. A participant's change of name on their account does not count as a change to the exam (no revision moves); the next change carries it.

### I2. IDE telemetry from the exam settings (medium) · done

Can start once T3 is done, with the development settings file and a token from the T6 script; it does not need R4.

- `LiveHubConnection`: URL and token from the settings (the hard-coded `WS_URL` goes); `Authorization` header on connect; refetch the settings before `expiresAt`; 4410 is final.
- `LiveTelemetryPolicy` decides from the settings; the existing consent dialog opens when `telemetry` is non-null.
- `Hello` keeps `projectId`; `studentId` matches the token's `sub`. Send a `State` after every `Welcome` (open issue from the live telemetry plan).
- The banner shows the proctoring connection; a collector that cannot be reached never blocks the exam.
- As built: what called `LiveTelemetryService.start()` before I2. Only `LiveTelemetryJournal.configure()`, behind a field hard-coded to `false`, so nothing connected. The sources, however, started unconditionally and sent every entry to the backend, which kept them in memory without bound (never sent). Now the sources start only once live telemetry runs, and the backend drops entries reported before the start or after the stop.
- As built: the switch. `telemetryProjectOf` (`src/common/telemetry-switch.ts`, pure) names the window's project when its exam settings (the cloud extension's `ExamSession.current`, so only the project the settings name) have a non-null `telemetry` block. An exam that has closed for the student does not start it (reopening the project after the exam asks nothing), but does not stop it either: the collector's 4410 does. `LiveTelemetryPolicy` follows `ExamSession.onDidChange`. `LiveTelemetryJournal` then opens the consent dialog; declining closes the workspace, accepting calls `start({ projectId, clientVersion, configHash })`. The frontend never handles the token: the backend reads it from `ExamStore` itself. A `telemetry` block that becomes `null` stops it. The telemetry extension now depends on the cloud extension.
- As built: the connection (`src/node/live-hub-connection.ts`, pure decisions in `proctoring.ts`). It reads the `telemetry` block from the copy `ExamStore` keeps on every attempt, so a token refreshed by the banner's polling is used at the next connection. The token goes as `Authorization: Bearer` on the upgrade; the log names the URL without query or fragment. `Hello.studentId` is the token's `sub`, decoded without verification. The `Hello` also carries `sessionId`: the student session last welcomed, kept per project in `<config>/exams/<project>.telemetry.json` (mode 600) with the token's `sub` and `aud`, so a restarted IDE resumes it, and a token for someone or something else does not. After a `Welcome` that resumes, pending entries keep their numbers and new ones follow both them and `ackedSeq`. Before I2, `setSeq(ackedSeq + 1)` could reuse the numbers of pending entries. A new session drops what was pending. Message handlers are registered once; before, each reconnection added another, so a `Welcome` was handled once per reconnection.
- As built: closes. 4410 (`ended`) and 4000 (`superseded`) stop for good. On 4401 or 4403 it stops and asks `ExamStore.refresh` once. It reconnects only if the new settings carry a different token, and only once per refusal: a token refused again before any `Welcome` stops it, even if the registry signs yet another one (each fetch may yield a new string). Otherwise it stays stopped as `refused`. 4400 waits 60 s; anything else retries with backoff (at most 10 s). Renewal: the settings are fetched again 10 min before `telemetry.expiresAt` (never sooner than 30 s from now, nothing once it has passed). A different token reconnects at once and resumes; the same token leaves an open connection alone (open decision 10).
- As built: `State` after every `Welcome`. The workbench source sends one as soon as the sources start; the backend keeps the last one reported and appends it again after every `Welcome`, before the flush.
- As built: the banner. `ExamSession.setProctoring(status)` adds a line to its tooltip for each of `connecting`, `connected`, `reconnecting` (the collector cannot be reached; "keep working: nothing is lost"), `ended`, `refused` ("tell your teacher") and `superseded`, and an icon after the time for all but `connected`, which the recording indicator on the right of the status bar already shows. Nothing in the exam waits on it. French strings are in `nls.fr.json`.
- As built: the workspace mode. `ProctoringWorkspaceModeResolver` (priority 200, above authoring's 100) answers `proctored` while live telemetry runs in the window (consent given), and stays so after the collector's 4410. `WorkspaceModeResolver` gains an optional `onDidChange`, which `YukibanaWorkspaceModeService` follows besides the workspace and `yukibana.json`, so the mode changes when live telemetry starts or stops.
- As built: tests. `proctoring.spec.ts` covers the token's subject, every close code, renewal timing and the logged URL. `telemetry-switch.spec.ts` covers the switch. `live-hub-connection.spec.ts` runs the connection against a local WebSocket server: the bearer header (never in the URL), `Hello.studentId`, resuming after a lost connection and after a restart, 4410, 4000, 4401 and 4403 with the same token, with another token then a second refusal, with no telemetry any more, and renewal with a new token and with the same one.
- As built: checked against the collector (its repository at T6), with settings from `exam-session --project <id>`. A harness ran the IDE's compiled backend classes with only `ExamStore` replaced by a reader of the file. Each of these passed: connected and had entries acknowledged; showed `reconnecting` while the collector was stopped, then resumed the same student session and sent what was made offline; a new backend (an IDE restart) resumed it too; a token for another exam session (4403) and an expired token (4401) each stopped after one refetch, with no retry; ending the session (`PATCH endTime: now`) stopped it on 4410; a connection after the end got 4410 at once. The browser IDE, started with `YUKIBANA_EXAM_SETTINGS` on a folder naming the project, then showed the consent dialog and connected (1 of 1 on the collector), with the banner showing connected, then reconnecting while the collector restarted, then resumed, then ended. The collector sets the flush cadence to 15 s while no teacher watches, so acknowledgements come that late.

### E1. End-to-end run (medium)

Registry, collector and IDE (or the simulator) together: one student with extra time; one who disconnects across the deadline; one with an expired token; one who edits their local settings to drop telemetry (the dashboard shows them as expected, not connected); two exams at the same time in two editions; a delay made while running reaching both the IDE and the collector.

## Phase 4: close and archive into the registry

**R5.** Close fetches `GET …/archive` once the session is `archived`, streams it into the bucket at `exams/<project>/archive.tar.gz`, records size and hash, checks the hash against the status, then `DELETE`s the session. Staff download it from the project's Exam tab. Check Workers' limits for large archives; multipart upload is the fallback. Decide whether the 30-day purge of archived projects removes exam archives.

## Phase 5 and later

- **R6.** Export straight to the institution's long-term storage: the registry gives a presigned URL at export time (`POST …/export`), the collector pushes and keeps the archive until the registry confirms the hash.
- Later: the analysis server (flags into the dashboard), replay from archives, accepting late submissions close to the version at the deadline, per-exam restrictions on IDE features, a locally runnable collector.

## Open decisions

| # | Decision | Default proposed |
| --- | --- | --- |
| 1 | Editor after the automatic submission | Read-only; late work is not part of exams for now |
| 2 | Close after the deadline | `deadline + 5 min`, required on every exam |
| 3 | Margin after the latest `closesAt` for `endTime` | 10 min |
| 4 | When participants see an upcoming exam | From the day before (title and times only) |
| 5 | Can a student be removed from an exam that is running? | Yes, staff only; the collector disconnects them |
| 6 | Collector retention | 30 days after `endTime`, or until `DELETE` |
| 7 | Do exam archives survive the 30-day purge of archived projects? | Decide before phase 4 |
| 8 | Who lands first: the exam (phase 1) or the storage change | Ask the colleague; the plan assumes the exam |
| 9 | Does moving one student's start (R3b) move their deadline and close too? | Yes: the whole window moves, so the student keeps the exam's length; extra time stays separate and lengthens it |
| 10 | Does the collector close a student connection when its token expires? | No: `exp` is `closesAt` plus a margin, and the session's end closes every connection anyway; the token is checked at each connection, and the IDE refetches its settings before `expiresAt` |
| 11 | Does the collector remember spent launch `jti`s across a restart? | No: they are kept in memory for at most 5 min, so a link spent just before a restart can be used once more by whoever holds it; persist them if that matters |
| 12 | How long does the dashboard cookie last? | 12 h, never past the exam session's `expiresAt`; a teacher reopens it from the Exam tab after that |
| 13 | Does the collector accept a token whose `aud` is an array holding the exam session? | Today yes (student and launch tokens), so a token naming X and Y opens both when they share a key, and a launch link can be spent once on each; the design says `aud` equal to the session: accept a string only, unless the registry needs arrays |
| 14 | May the public routes tell whether an exam session id exists? | Yes: `GET /sessions/:id/` and the WebSocket upgrades answer 404 for an unknown id without signing in (the page must load to read its token), unlike the management API; ids are random UUIDs |
