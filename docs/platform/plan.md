# One platform: storage and architecture migration plan

2026-12-10. A proposal. It unifies Yukibana Cloud, Yukibana Light, Yukibana
Papers and the desktop IDE in one repository. They get one account system,
one project model and one collaboration system. Live review is designed in
[../review/plan.md](../review/plan.md).

Revised the same day: Light's execution frame on `light.yukibana.run`
(prototyped and measured) replaces the sync frame on `sync.yukibana.dev`.
Light now runs no untrusted code on its own origin, so it holds its login
itself.

## Where we are

| | Yukibana Cloud | Yukibana Light | Yukibana Papers | Desktop IDE |
|---|---|---|---|---|
| Repository | `Yukibana-Ed/Yukibana` (`cloud/`) | `tothambrus11/yukibana-cloud` (`light/`) | `Yukibana-Ed/papers` | `Yukibana-Ed/Yukibana` (`ide/`) |
| Site | cloud.yukibana.dev | light.yukibana.dev | papers.yukibana.dev, with user-content-papers.yukibana.run | desktop app |
| Accounts | Supabase Auth: GitHub or email code, plus an OAuth 2.1 server for the CLI and IDE | none | the "Yukibana Papers" GitHub App's login, held in a sealed cookie | the cloud's, through the website |
| Project files | none: releases and submissions are archives in R2 | the URL (`#project=`), sessionStorage and localStorage, one project per language | a GitHub repository, plus one room per branch (a Durable Object, Yjs) | files on disk |
| GitHub | an App with metadata only, which links repositories so their CI can publish without a token (OIDC) | none | an App with read and write access to contents | none |
| Toolchain | pnpm 12, catalog, TS 7, Kit 3.2, 4 spaces | pnpm 12, pinned versions, one lockfile per pack, TS 6, Kit 3.1, tabs | pnpm 12, catalog, TS 7, Kit 3.2, 4 spaces | as Cloud |

## Where we are going

- **One repository** with three products and the course registry:
  - **Light**, the browser IDE;
  - **Papers**, the paper editor, which can be deployed alone without the
    education features;
  - **the desktop IDE**;
  - **Cloud**, the course registry: courses, editions, assignments, releases
    and submissions. It is also the home that lists your projects.
- **One account**, used by every product.
- **One GitHub App, "Yukibana"**, connected to an account separately from
  signing in.
- **Three ways to keep a project:**

| Kind | Where its files are | Needs an account | Shared by | Products |
|---|---|---|---|---|
| **Scratch** | the browser: URL, sessionStorage, localStorage | no | copying the URL, which gives the receiver a copy of their own | Light |
| **Cloud** | a room (working copy) and commits in Yukibana cloud, plus a copy on each device | yes | members and links | Light, Papers, IDE |
| **GitHub** | a room per branch (working copy) and the GitHub repository | yes, with GitHub connected | GitHub access, members and links | Light, Papers, IDE |

Scratch stays exactly as Light works today (`project.ts`,
`project-link.ts`). It gains one action, **Save to cloud**, which turns the
scratch project into a cloud project after signing in. The scratch project
and its links stay as they are. A scratch project is never co-edited live,
and a project too large for a URL can only be shared by saving it to the
cloud.

## Principles

1. **The room is the working copy.** Backends store commits. Editing never
   waits for a backend, GitHub included, to be reachable.
2. **Untrusted code never runs on yukibana.dev.** Project code, language
   packs and compilers run on `yukibana.run`, a different registrable
   domain, which holds no login and no cookie:
   - Light starts every pack worker (language servers, runners, explorers,
     the debugger) in its **execution frame**, a hidden frame on
     `light.yukibana.run`. Light's own origin can therefore hold the login.
   - Papers compiles in `user-content-papers.yukibana.run`, as today.
   - A web project's preview stays an opaque sandboxed frame (no
     `allow-same-origin`): no storage, no cookies, no service worker.
3. **Offline first.** Editing, language servers and running code work offline
   in Light, and reopening a project is near instant. Tabs on one device sync
   without the network.
4. **The cloud transforms nothing.** Starters, assemblies and submission
   archives are built in the browser or by the CLI.
5. **Layers.**
   - `packages/` never imports from an app.
   - Papers never imports education code or education tables.
   - A boundary test enforces both.
6. **One region.** Rooms in the EU (`jurisdiction: 'eu'`), and R2 and Postgres
   in the EU.
7. **Git's own terms** in code and interface: repository, branch, commit,
   push, pull.

## Target architecture

```text
cloud.yukibana.dev        Cloud: sign-in, project home, courses, share links, GitHub App callbacks, API
light.yukibana.dev        Light: editor, login token, IndexedDB copies, outbox, the socket to the room
  └─ light.yukibana.run   execution frame: every pack worker and every program; no login, no cookie
papers.yukibana.dev       Papers: editor and review; holds the Papers session
  └─ user-content-papers.yukibana.run   compilers, language server, preview; no token
rooms (Durable Objects)   one per cloud repository, or per branch of a GitHub repository; Yjs text + review
Postgres (Supabase, EU)   core schema (accounts, repositories, grants, links) + edu schema (courses …)
R2 (EU)                   commits, binary files, releases, submissions, engine and pack assets
GitHub                    optional backend, through the one Yukibana App
desktop IDE               its backend joins rooms and keeps files on disk in step
```

### Accounts and sign-in

- **Supabase Auth is the only identity:** GitHub or email code, and later an
  institution's OIDC provider.
- **Light, Papers and the desktop IDE are OAuth clients of the cloud**, as
  the CLI and IDE are today.
  - Signing in sends people to `cloud.yukibana.dev/auth/connect` and back.
  - Someone already signed in only approves, or is not asked at all for our
    own apps.
- **Light keeps its token in its own storage** (IndexedDB) and calls the
  API with a bearer token, never a cookie. Nothing Light runs for a project
  can reach that storage: it runs on `light.yukibana.run`. The cloud's own
  cookies stay `SameSite=Lax` or `Strict`, never `None`, because `None`
  cookies are sent even from another site (measured in E1).
- **Papers' GitHub login goes away as a way to sign in.** Existing Papers
  users sign in with GitHub through Supabase, which reaches the same GitHub
  identity.

### The one GitHub App

- **Permissions:** metadata, and read and write access to contents.
  - Contents, unlike Administration, needs no special approval, but an
    organisation's owner still installs the App.
  - People who want GitHub but can't install it create the repository in
    their own account.
- **One callback, on the cloud:** `cloud.yukibana.dev/github/callback`, plus
  the App's setup URL. A signed `state` says which product and page to
  return to, and only our own origins are accepted. So every product's
  "Connect GitHub" ends where it started, and the App needs a single callback
  URL.
- **Tokens:**
  - The user's token and refresh token are kept encrypted server-side, so
    pushes are made as that person.
  - Background reads (checking branch heads, fetching pull-request comments)
    use the installation token.
- **The cloud's repository links** keep working unchanged: they bind GitHub's
  ids and the OIDC token of a CI job, not an App.
- **Moving from the "Yukibana Papers" App:**
  - Both Apps are accepted for a transition period.
  - Papers asks for the new App when it opens a repository that only has the
    old one.
  - The old App is retired once no repository opened in the last 30 days
    still depends on it.

### Rooms

- **One shared room service**, from `papers/apps/room`, for Light and Papers.
  The room knows nothing of what a document means:
  - a text document and a review document;
  - presence;
  - usage limits.
- **Room names use ids, not names:**
  - `repo:<repository id>` for a cloud repository;
  - `gh:<GitHub repository id>:<branch>` for a GitHub repository.

  Today a room is named by owner/repository/branch (`roomName` in Papers'
  `hooks.server.ts`), so renaming or moving a repository on GitHub silently
  starts an empty room.
- **Sync:**
  - **Alone or together:** `batched` while one person is connected, `live`
    with two or more.
  - **Cost:** hibernation means an idle socket costs nothing, and nothing in
    the room may keep it awake.
- **Review:** the server writes review entries and signs who wrote them, as
  [../review/plan.md](../review/plan.md) describes. This comes before any
  link lets in people outside the repository.

### Storage backends

```ts
interface StorageBackend {
    readonly kind: 'cloud' | 'github';
    readonly branches: boolean;                     // false for cloud
    heads(since?: string): Promise<{ heads: Map<string, CommitRef>; tag: string } | null>;
    readTree(commit: CommitRef): Promise<Tree>;
    /** Commits on `branch` only if its head is still `parent`; otherwise reports the head it found. */
    commit(branch: string, parent: CommitRef, tree: Tree, meta: CommitMeta): Promise<CommitRef | { conflict: CommitRef }>;
}
```

- **Cloud:**
  - A commit is a tar.gz of the tree in R2 plus a row in Postgres, written
    with the existing tar code in `packages/client`.
  - There is one branch.
  - The 5-minute backup the room asks for goes to R2.
- **GitHub:**
  - Commits go through GitHub's Git Data API with the user's token, and are
    never forced.
  - Branch heads are checked with ETag requests on open and about once a
    minute while a room is in use.
  - When a branch is merged, its unresolved threads move to the target
    branch.
- **Shared by both:**
  - one three-way merge of an outside change into the room, starting from
    Papers' `merge.ts` and base-file code;
  - the outbox and "ahead N" display;
  - one conflict view.

  The same merge handles pushes from the CLI or desktop IDE and new starter
  versions.
- **Changing backend:**
  - cloud → GitHub: push the history to an empty repository;
  - GitHub → cloud: import the latest commit.

  Rooms are keyed by repository id, so a change of backend keeps everyone's
  working copy.

### Data model

New tables go in a `core` schema that Papers alone can deploy. The existing
education tables stay in `app`. That keeps today's migrations, policies and
`app.*` functions as they are.

| Table | Fields | Notes |
|---|---|---|
| `core.account` | id (= `auth.users.id`), display name, avatar, platform admin flag | `app.app_user` keeps the teacher role and the GitHub login |
| `core.repository` | id, title, kind (`light` language or `paper`), backend (`cloud` \| `github`), created_by, archived_at, GitHub repository and owner ids | "project" stays the course assignment (`app.project`), so the files are a repository |
| `core.grant` | repository, subject (account, team, or a group such as edition staff), role (`owner`, `write`, `comment`, `read`), identity (`named` \| `anonymous`), link, expiry | Course access is derived by functions, never copied |
| `core.member_activity` | repository, account, last_opened_at | The home page's recent projects, across products |
| `core.share_link`, `core.pseudonym` | as in the review plan | |
| `core.commit` | id, repository, parent, author, message, created_at, tree key and sha256 | Cloud backend only |
| `core.github_connection` | account, encrypted user token, installations | |
| `app.project` (existing) | + `source_repository`, + `team_based` | The teacher's source: cloud or GitHub |
| `app.project_release` (existing) | + `commit` | Published from Light, or from the tag Action as today |
| `app.team`, `app.team_member` | | Group assignments |
| `app.student_repository` | project, owner (account or team), repository, template release | Unique per (project, owner): the first member to open it creates it |
| `app.submission` (existing) | + `commit`, + `team` | Still append-only, still timed by the server |

**Migrations:** core migrations in `db/core/`, education migrations in
`db/edu/`. A script lays them out in one ordered folder for the Supabase CLI:
both sets for our deployment, only core for Papers alone.

## Light

- **Scratch mode:** unchanged, at `light.yukibana.dev/#project=…`, with Save
  to cloud.
- **Repository mode,** at `/r/<repository id>` (plus `/<branch>` on GitHub):
  - **Files:** a `Y.Doc` kept in Light's IndexedDB and synced with the room,
    with `Y.Text` for text files and binary files stored by hash. One tab
    holds the room's socket (a Web Lock) and `BroadcastChannel` reaches the
    others.
  - **Editor:** y-monaco binds Monaco to the shared text.
  - **Undo:** Yjs undo, which only undoes your own changes, replaces the
    multi-file undo in `workspace-edits.ts`.
  - **Language pack:** from `repository.kind`.
- **Execution frame** (prototype: `light/prototypes/execution-frame/` on
  `tothambrus11/yukibana-cloud`, branch `claude/confident-goldberg-r7mviz`):
  - **Workers shaped like `Worker`.** `WorkerFrame.spawn` returns a
    `RemoteWorker` that Monaco, the LSP client and the run pool use
    unchanged. Each worker has its own `MessageChannel` to the page, so its
    messages never wait on the frame's main thread.
  - **One bootstrap,** built into the frame's script and started as a blob,
    makes that port the worker's own and imports the pack's module, which
    runs unmodified. Packs find their files from `import.meta.url` only
    (Python's and Linux's were changed to).
  - **stdin stays in the frame:** a `SharedArrayBuffer` cannot cross into the
    page's agent cluster. The frame makes a buffer per run and writes the
    lines the terminal sends.
  - **Project files travel by message,** never in a URL. The URL-encoded
    project remains for scratch sharing only.
  - **One mode:** the app always uses the frame; the run site is a build
    setting, never a page parameter. Embeds without a login (a docs
    site's snippets) keep the in-page `workerTransport`.
  - **Opened with the page**, in parallel with Monaco, so its load is hidden.
  - **A warm runner** for every language whose packs are on the device: a
    runner is started ahead of each Run. JavaScript first.
- **Measured** (real app, JavaScript, 15 ms added to every request):
  completion, hover and diagnostics are the same as in-page (105.6 against
  105.5 ms, 10.5 against 10.8 ms). Run to first output is 16 to 19 ms with
  a warm runner, against 28 ms in-page today and 52 ms in the frame without
  one. The frame adds 0.1 to 0.3 ms per message and copies large buffers
  between processes (about 0.7 GB/s), so large data stays inside it: the
  debugger gets the compiled program from the runner directly, not through
  the page.
- **Offline:**
  - Light's service worker keeps the app and every opened repository's
    files, as `verified-cache.ts` already checks them.
  - The run site has a service worker of its own, registered by the frame
    (partitioned under Light's site), serving the frame and the packs with
    the same check, its file table inlined in its script, because every
    program on that origin can write its Cache Storage.
  - "Make available offline" asks the frame to cache the language packs,
    because Light cannot write the run site's caches, and also keeps, for
    students, the starters of open assignments.
  - An expired login never blocks editing.
- **Courses:**
  - **Publish:** `starter.ts` and `@yukibana/client` replace `node:crypto` and
    `node:path` with web equivalents, so publishing builds both archives in the
    browser from a commit.
  - **Preview as student:** editable, kept only on the device or not at all,
    with Start over.
  - **Students:** they get a repository made from the newest starter, and
    `readOnly` and `hidden` from `yukibana.json` are enforced. Submitting
    packs with the same code as the CLI.
- **Security:**
  - The execution frame trusts only an allowlisted embedder (its
    `frame-ancestors`, and the same list in its script), starts only `.js`
    files of its own `packs/`, and reads every worker reply as data.
  - The run site sends COEP `require-corp`, CORP `cross-origin` and no cookie;
    a host that cannot send headers cannot be the run site.
  - Light's main thread never runs project code; a test enforces this.
  - What a language server or runner sends is data from a project: markdown
    is rendered untrusted (Monaco's sanitiser, no command links), the
    terminal shows text, and Light has a strict CSP (`script-src 'self'`).
  - Light's cached files stay checked by `verified-cache.ts`.

## Papers

- **New paper** opens a cloud repository by default, without GitHub. Adding
  an existing GitHub repository stays available, and GitHub can be linked
  later.
- **The project home** lists recent projects from `core.member_activity`.
- **Comments** live in the room. GitHub pull-request comments are shown
  alongside, and people with GitHub can reply.
- **Alone:** core schema, rooms, Papers and its content origin, the GitHub
  App's details from configuration, and no education code.

## Desktop IDE

- **Joins rooms:** the backend holds the login, the socket and the copy of
  the branch (in the IDE's data folder), and editors bind to it locally.
- **Disk and room in step:**
  - The room's changes are written to disk with a write-and-rename, and the
    IDE ignores its own writes.
  - Other tools' changes are compared with the last known content and sent as
    edits.
  - Build output, `.git`, `.theia` and `node_modules` are left out, using the
    same exclude rules as submissions.
  - Large changes, such as a `git checkout` across hundreds of files, are
    confirmed before sending.
- **Opening:** `yukibana://` links open cloud and GitHub repositories.

## Repository layout

**Step one imports each repository as it is.** Its paths and its CI keep
working, and nothing is reorganised on the same day:

```text
/                    Yukibana as today (cloud/, ide/, packages/, action/, docs/)
papers/              the papers repository, unchanged inside
light/               light/ from tothambrus11/yukibana-cloud, unchanged inside (its own workspace)
.github/workflows/   ci.yml …, papers-*.yml, light-*.yml
```

**The layout it grows into:**

```text
apps/      cloud, light, light-frame, papers, papers-content, rooms, ide, cli, action
packages/  design, client, config, collab-protocol, collab-client, review-model, review-ui,
           storage, accounts, papers/* (compiler, lsp, tex, engines), light/* (protocol, runtime, monaco)
light/packs/   language packs: one lockfile each, their own CI and pack store, as today
db/core, db/edu
docs/
```

**Workspaces:**
- Light keeps `sharedWorkspaceLockfile: false` and its own
  `pnpm-workspace.yaml` until its app moves to the shared catalog (TS 7,
  Kit 3.2).
- Its packs never move to the shared catalog: one lockfile per pack is how
  their builds stay reproducible.
- Formatting stays per folder (tabs in `light/`, 4 spaces elsewhere) until a
  code move touches it, so blame stays readable.

## Migration phases

Each phase ships on its own and leaves every product working.

### 1. One repository

- **Import with history:** `git subtree add --prefix=papers` and
  `--prefix=light` into `Yukibana-Ed/Yukibana`.
- **CI:**
  - Move the workflows, prefixed `papers-` and `light-`, with path filters
    and `working-directory`.
  - Light's workflows already use `light/` paths.
  - A single `ci-ok` check depends on the products a change touches.
- **Deploys:** the Worker names, domains and secrets stay as they are. The
  secrets are copied into the new repository's environments.
- **Light's pack store:**
  - Builds sit on the `light-packs` and `light-toolchains` prereleases. Their
    attestations name the old repository and `refs/heads/main`.
  - `gh attestation verify` accepts both repositories until the monorepo's
    main has rebuilt every toolchain unit. The C++ and Swift units take hours,
    so schedule that.
  - `setup.sh` and the release workflow then read from the monorepo.
- **Then:** move open issues (GitHub's transfer), archive the old
  repositories with a link, and drop the commit pin of `@yukibana/design` for
  a workspace link.
- **Exit:** all three products deploy from `main` of the monorepo, and the old
  repositories are read-only.

### 2. Shared packages

- **Extract from Papers without changing behaviour:**
  - `room-protocol` becomes `collab-protocol`;
  - `apps/room` becomes `apps/rooms` on `collab-room`;
  - `lib/room` becomes `collab-client`;
  - `lib/comments`, `lib/review` and the thread model become `review-model`
    and `review-ui`, with a CodeMirror adapter now and a Monaco one later.
- **Add the boundary test.**
- **Exit:** Papers works as before, built from shared packages.

### 3. Accounts

- **Papers signs in through the cloud** as an OAuth client.
- **Sessions:** existing Papers sessions end once, and people sign in again
  with GitHub.
- **The Yukibana GitHub App** replaces both Apps, with the transition
  described above.
- **Accounts and recent projects:** `core.account`, and
  `core.member_activity` filled on every open.
- **Exit:** one account across Cloud and Papers, and one GitHub App.

### 4. Core repositories and safe review

- **Data:** `core.repository` and `core.grant`. Every GitHub repository opened
  in Papers gets a row on first open.
- **Rooms move to id names:**
  - A room for an old name is copied into the new one on first open: text
    log, review log and base files.
  - The old room is deleted once the copy has been confirmed.
- **Review hardening:** the server writes review entries, signatures, the
  presence table and immediate removal.
- **Then share links:** named, and anonymous with pseudonyms.
- **Exit:** forged comments are impossible, links work, and the home page
  lists recent projects.

### 5. Cloud storage

- **Commits:** `core.commit`, commits in R2, the storage interface, and the
  shared merge and outbox.
- **Papers:** New paper creates a cloud repository by default; linking to
  GitHub and unlinking both work.
- **Backups:** the 5-minute backup goes to R2 for cloud repositories.
- **Exit:** a paper can be written, shared, reviewed and committed with no
  GitHub involved.

### 6. Execution frame

Can start right after phase 1; it touches nothing but Light, and must ship
before Light holds a login.

- **Runtime:** `WorkerFrame`, `RemoteWorker` and `frameTransport` in
  `@yukibana/runtime`, the frame's messages in `@yukibana/protocol`, and
  `light/frame/`, from the prototype.
- **Run site:** `light.yukibana.run` on its own Worker, with its headers, the
  allowlist, and the packs served from there.
- **Run site service worker,** with the verified cache, and the frame's
  "cache this pack" request for Make available offline.
- **Warm runners** for languages whose packs are on the device; the debugger
  takes the program from the runner inside the frame.
- **Tests:** the app's e2e for every pack through the frame, the cross-site
  checks (`check.mjs`), and `latency.mjs` against in-page in CI, which fails
  on a regression.
- **Exit:** no pack code runs on `light.yukibana.dev`, in Chromium, Firefox
  and Safari, online and offline, and Run and the language servers are at
  least as fast as before.

### 7. Light repository mode

- **Login and sync** in Light's own origin: the OAuth client, the token in
  IndexedDB, the outbox and the room socket.
- **Editor:** the Yjs workspace, y-monaco, Yjs undo, binary files,
  `/r/<id>`, and Save to cloud from scratch.
- **Review:** the Monaco review adapter, so Light gets the same comments and
  suggestions as Papers.
- **Offline:** the "Make available offline" control.
- **Exit:** a Light project can be created, co-edited, reviewed, run and
  committed online and offline, and scratch is unchanged.

### 8. Courses in Light

- **Teachers:** source repositories for assignments (cloud or GitHub),
  Publish from Light, and Preview as student.
- **Students:** repositories from starters, Submit from Light, offline
  submissions waiting in the outbox, and pulling in a new starter through the
  merge.
- **Teams** for group assignments.
- **Exit:** a whole assignment runs from creation to grading without GitHub
  and without the desktop IDE.

### 9. Desktop IDE live editing

- The backend joins rooms, keeps disk in step, and opens projects through
  `yukibana://`.
- **Exit:** Light, Papers and the desktop IDE edit one repository together.

### Later

- **Structured peer review of snapshots:** rounds, allocation, release, staff
  feedback, self-assessment. See
  [../review/peer-review-research.md](../review/peer-review-research.md).
- **Yjs 14** once it's stable, which could replace the room's own authorship
  tracking.
- **A kit for deploying Papers alone.**
- **Self-hosting outside Cloudflare:** S3 adapters, a Node host for the
  rooms, and tested export and restore.

## Costs

The target is under $100 a month for 1,000 students:
- Workers Paid ($5).
- Durable Objects, which stay at a few dollars while rooms hibernate and
  batch.
- R2 for commits, releases and submissions: a few dollars.
- Supabase Pro ($25), plus SMTP for email codes.

Measure the rooms with their `usage` table before relying on these numbers.
Light's packs and Papers' engines are static files that never change, served
from R2 and cached by Cloudflare.

## Risks

| Risk | Phase | Mitigation |
|---|---|---|
| Light's pack store attestations tie builds to the old repository | 1 | Accept both repositories until main has rebuilt; schedule the long C++ and Swift builds |
| Workflow path rewrites break a release | 1 | Run every release workflow by hand once on the monorepo before archiving |
| Re-signing all Papers users | 3 | One announced cut-over; GitHub sign-in reaches the same person |
| Copying rooms to id names loses unsaved work | 4 | Copy first, compare state vectors, delete the old room only after confirming |
| Anonymity leaks through a path nobody checked | 4 | The frame-inspection test in the review plan, run in CI |
| Multi-file undo, binary files and one-language-per-project in Light | 7 | Prototype undo on Yjs before the rest of the phase |
| Theia live editing against disk (checkouts, formatters, encodings) | 9 | Last on purpose; property tests of disk sync |
| Offline storage evicted (Safari) | 7 | `navigator.storage.persist()`, and a visible outbox |
| The frame's isolation and storage in Firefox and Safari: `allow="cross-origin-isolated"` (stdin), a service worker in a cross-site frame, partitioned storage | 6 | Measured in Chromium only: test both before the phase starts; without isolation, programs see end of file on stdin, as on a page that is not isolated |
| A second process per tab for the frame (memory on low-end laptops) | 6 | Measure; one frame per tab, kept for the tab's life |
| A project's content reaching Light's origin through what a server or runner sends (hover markdown, terminal links) | 6 | Untrusted rendering everywhere, a strict CSP, and a test with hostile server output |

## Open decisions

1. Is `Yukibana-Ed/Yukibana` the monorepo's home? This plan assumes so.
2. Interface wording: "project" everywhere, or "repository" for GitHub ones?
   The tables say repository, because `app.project` is the course
   assignment.
3. Do Papers repositories have a language (`latex`, `typst`) in `kind`, or is
   it read from the files?
4. How long do both GitHub Apps coexist: a fixed date, or until no recently
   opened repository needs the old one?
5. Do readers appear on cursors and in the list of who is here (from the
   review plan)?
