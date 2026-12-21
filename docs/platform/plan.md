# One platform: storage and architecture migration plan

2026-12-10. A proposal. It unifies Yukibana Cloud, Yukibana Light, Yukibana
Papers and the desktop IDE in one repository. They get one account system,
one project model and one collaboration system. Live review is designed in
[../review/plan.md](../review/plan.md).

Revised the same day: Light's execution frame on `light.yukibana.run`
(prototyped and measured) replaces the sync frame on `sync.yukibana.dev`.
Light now runs no untrusted code on its own origin, so it holds its login
itself.

Revised again after three adversarial reviews (goals and correctness,
security, performance and cost), and to build on Yjs 14, whose beta testers
we become.

Revised 2026-12-14 with Ambrus's answers: no language kind in the database,
only writers show a cursor, Light deploys from the monorepo, and Light is not
embedded in other sites. Also corrected: Papers' editor is Monaco, Yjs 14 is
the `@y/y` package, and Papers already keys files by git blob id.

Revised again 2026-12-14 with the design of projects and assignments
([Projects and assignments](https://claude.ai/artifact/XoUATbUw2Pyf4qAo2ZxCnd)):
an assignment points at a release of a source project, course staff reach
projects through assignments, Light and Papers become one workbench, and
live scratch has separate edit and view links.

Revised 2026-12-21 with Ambrus's answers: prose says project for what people
make, readers show in who is here, live scratch is for Light's code first,
and Typst and LaTeX descriptions may come after phase 8.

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
- **One workbench** for code and papers: Light and Papers share the
  project home, the file tree, the editor, review and the merge window.
  Languages and document engines are packs. Papers alone is the workbench
  with document packs and no education code.
- **One account**, used by every product.
- **One GitHub App, "Yukibana"**, connected to an account separately from
  signing in.
- **Four ways to keep a project:**

| Kind | Where its files are | Needs an account | Shared by | Products |
|---|---|---|---|---|
| **Scratch** | the browser: URL, sessionStorage, localStorage | no | copying the URL, which gives the receiver a copy of their own | Light |
| **Live scratch** | every browser, plus a link room's checkpoint, deleted after 7 days without edits | no | an edit link and a view link | Light; Papers through the same workbench, with nothing built for it alone |
| **Cloud** | a room (working copy) and versions in Yukibana cloud, plus a copy on each device | yes | members and links | Light, Papers, IDE |
| **GitHub** | a room per branch (working copy) and the GitHub repository | yes, with GitHub connected | GitHub access, members and links | Light, Papers, IDE |

Scratch stays exactly as Light works today (`project.ts`,
`project-link.ts`). It gains one action, **Save to cloud**, which turns the
scratch project into a cloud project after signing in. The scratch project
and its links stay as they are. A project too large for a URL is shared
live, downloaded as a bundle, or saved to the cloud.

**Live scratch** is designed in
[Live scratch projects](https://claude.ai/artifact/NPAME6mTY3C4zN4ZJU3u89):
`/new/<language>` makes a scratch project in the browser with no server call,
and **Share live** turns it into a link room (`scratch:<random id>`) that
anyone with the link opens, with no account. Edit and view keys are HMACs of
the room id, the role and a key version under the Worker's secret, carried in
the URL fragment; the creator's device keeps the owner key, which makes new
links, locks editing and hands the keyboard to a viewer. Share live is behind
Turnstile and a rate limit. Each person runs their own copy, and Share output
relays terminal text without storing it.

## Principles

1. **The room is the working copy.** Backends store commits, which cloud
   projects call versions. Editing never waits for a backend, GitHub
   included, to be reachable.
2. **Untrusted code never runs on yukibana.dev.** Project code, language
   packs and compilers run on `yukibana.run`, a different registrable
   domain, which holds no login and no cookie:
   - Light starts every pack worker (language servers, runners, explorers,
     the debugger) in its **execution frame**, a hidden frame on
     `light.yukibana.run`. Light's own origin can therefore hold the login.
   - A web project's preview is a page of the run site too, no longer a
     `srcdoc` on Light's page.
   - Papers compiles in `user-content-papers.yukibana.run`, as today.
   - Programs there are confined: the frame's CSP lets them connect only to
     the run site, and a worker in which project code ran is never given
     another project's run.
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
7. **Git's own terms** for git: branch, commit, push, pull, in GitHub
   projects. Cloud projects save by themselves and speak of versions
   (below). What people
   make is a project, in prose and in the interface, whether the cloud or
   GitHub keeps it; "repository" names a GitHub repository or this one.

## Target architecture

```text
cloud.yukibana.dev        core routes (sign-in, accounts, projects, grants, links, GitHub App) + courses
light.yukibana.dev        Light: editor, login token, IndexedDB copies, outbox, the socket to the room
  └─ light.yukibana.run   execution frame and web preview: every pack worker and program; no login, no cookie
papers.yukibana.dev       Papers: editor and review; holds the Papers session
  └─ user-content-papers.yukibana.run   compilers, language server, preview; no token
rooms (Durable Objects)   one per branch of a project (a cloud project has one); Yjs 14 text + review
Postgres (Supabase, EU)   core schema (accounts, projects, grants, links) + edu schema (courses …)
R2 (EU)                   commits, binary files, releases, submissions, engine and pack assets
GitHub                    optional backend, through the one Yukibana App
desktop IDE               its backend joins rooms and keeps files on disk in step
```

**Core and courses.** Accounts, projects, grants, links, storage and the
GitHub App are core: routes built from `packages/accounts` and
`packages/storage`, mounted by the cloud next to the course routes, and
deployed alone by Papers alone (`apps/core`). Papers needs only core.

### Accounts and sign-in

- **Supabase Auth is the only identity:** GitHub or email code, and later an
  institution's OIDC provider.
- **Light, Papers and the desktop IDE are OAuth clients of the cloud**, as
  the CLI and IDE are today.
  - Signing in sends people to `cloud.yukibana.dev/auth/connect` and back.
  - Someone already signed in is not asked again for our own web apps, whose
    exact https redirect URIs are registered. A loopback redirect (the IDE,
    the CLI) always asks, since any local user can listen on a port.
- **Light keeps its token in its own storage** (IndexedDB) and calls the
  API with a bearer token, never a cookie. Nothing Light runs for a project
  can reach that storage: it runs on `light.yukibana.run`. The cloud's own
  cookies stay `SameSite=Lax` or `Strict`, never `None`, because `None`
  cookies are sent even from another site.
- **Client tokens do less than a session:** the API checks the token's
  client, and no client token unmasks a reviewer or performs a platform
  administrator's operation. Refresh tokens are short-lived and rotate on use.
- **Papers' GitHub login goes away as a way to sign in.** Existing Papers
  users sign in with GitHub through Supabase, which reaches the same GitHub
  identity.

### The one GitHub App

- **Permissions:** metadata, and read and write access to contents.
  - Contents, unlike Administration, needs no special approval, but an
    organisation's owner still installs the App.
  - People who want GitHub but can't install it create the repository in
    their own account.
- **A new App,** not an upgrade: raising an existing App's permissions waits
  for every installation's owner to approve, the same click as installing a
  new one, and a new App leaves both old ones working meanwhile.
- **One callback, on the cloud:** `cloud.yukibana.dev/github/callback`, plus
  the App's setup URL.
  - The `state` is bound to the session in a sealed `__Host-` cookie, as
    `cloud/web/src/lib/server/github-cookie.ts` does today. It says which
    product and page to return to; only our own origins are accepted.
  - An `installation_id` from the setup URL is kept only if the user's own
    token lists it (`/user/installations`).
- **Tokens:**
  - The user's token and refresh token are kept encrypted server-side, so
    pushes are made as that person, also from the outbox of a device that
    reconnects. This replaces the fifteen-minute sealed token of
    [../cloud/design.md](../cloud/design.md), which is updated with it.
    Refreshing takes a per-account lock, because GitHub's refresh tokens are
    single use. Disconnecting GitHub deletes them.
  - Background reads use the installation token: fetching pull-request
    comments, and a branch's files for people with a grant but no GitHub
    access (below).
- **Webhooks** (`push`, `pull_request`), verified with the App's secret and
  handled once per delivery id, tell the cloud about new heads and merges.
  The cloud took no webhooks so far; rooms in use still check heads with
  ETag requests in case a delivery is lost.
- **Roles on GitHub repositories come from GitHub:** admin or maintain is
  owner (and may share), write is write, read is read, checked at every
  ticket. Opening a GitHub repository first creates its project row and
  gives no role.
  Installation-token reads serve only grants that an owner by that rule
  created, so nobody shares a private repository they could merely read.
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
- **Room names use ids, not names:** `repo:<repository id>:<branch>`, where
  the id is `core.repository`'s and a cloud project's one branch is
  `main`. Changing backend therefore keeps the room.

  Today a room is named by owner/repository/branch (`roomName` in Papers'
  `hooks.server.ts`), so renaming or moving a repository on GitHub silently
  starts an empty room. Rooms are also created without
  `.jurisdiction('eu')` today; the renamed ones are created in the EU.
- **Yjs 14,** published as `@y/y` (with `@y/protocols`; the `yjs` package
  stays on 13), pinned to an exact release candidate, behind one package
  (`collab-protocol`), so a renamed class changes one place:
  - **Attribution** replaces the room's own `writers` and `deletions`
    tables. The room computes it from the connection, never from what a
    client sends: each client id belongs to the connection that first wrote
    with it, and an update under a client id another connection owns is
    refused. Today a second writer reusing a client id is credited to the
    first.
  - Attributions are synced to every reader, anonymous outsiders included,
    so they hold an opaque id per project (a grant's or a pseudonym's),
    never an account or a login.
  - The room's check that a commenter's update changes no text (`changesText`)
    is tested again against Yjs 14's encoding, with fuzzed hostile updates.
- **Presence:** the room relays only a fixed schema (cursor, selection,
  idle) and drops every other field. Papers puts the login in presence
  today, and an old build or a bug would otherwise broadcast an anonymous
  reviewer's account.
  - Only writers show a cursor and selection: the room drops both from the
    presence of a connection without write access.
- **Storage:** rooms of every kind keep updates in memory and write one
  checkpoint when the room goes quiet, at most every 10 seconds, and when the
  last person leaves. On waking, a room asks every open socket for what it is
  missing (sync step 1 from the room), so an eviction loses nothing a browser
  still holds. This writes at most about 360 rows an hour instead of about
  24,000 for a log of every update (Ambrus, 2026-12-14: no need to log every
  update). A checkpoint is stored in parts under 2 MB, the largest value a
  Durable Object stores.
- **Compaction** (Ambrus, 2026-12-21: the documents would otherwise grow
  forever):
  - Rooms keep `gc` on, so deleted text is dropped, but every edit leaves
    metadata. Measured on @y/y 14.0.0-rc.31 with simulated typing, one
    character per transaction: a file held at 39 KB of text reached 143 KB
    of state after 300,000 keystrokes in the V2 encoding, and 551 KB in V1;
    the same text in a fresh document is 39 KB.
  - When a room is empty and its state is more than twice its text, or over
    1 MB, it starts a fresh document from the current files: a new epoch.
    Nobody connected notices, since nobody is.
  - The fresh document keeps who wrote what (text inserted in runs per
    author, each with its attribution) and every comment's anchor; undo
    stacks start again, as they do on a reload.
  - A device that returns on an older epoch with edits the room never saw
    sends them through the three-way merge (below), against the room's last
    state before compaction, which it keeps for 30 days, then against the
    last version or commit.
- **Sync:**
  - **Alone or together:** `batched` while one person is connected, `live`
    with two or more, coalescing updates for about 50 ms.
  - **Cost:** hibernation means an idle socket costs nothing, and nothing in
    the room may keep it awake. The sweep alarm is set for the earliest
    silence and stops when everyone is idle, so a ghost cursor lasts at most
    about 15 seconds. A batched send loads base files only when it needs
    them, not with every `RoomCore`.
  - **One socket per device and project,** in Light and Papers alike: one
    tab holds it (a Web Lock) and `BroadcastChannel` reaches the others.
  - **Coming back online** (Ambrus, 2026-12-21: a merge is always something
    you know about). Yjs merges whatever is typed while connected, short
    drops included. Edits made offline are held on the device, with the
    files' text from the moment the connection dropped as the merge base;
    the room needs no history for it. Yjs alone would give text nobody
    wrote where both sides touched the same spot: two identical typo fixes
    become "thethe", two rewrites of a word become "colourhue", and text
    typed into a paragraph someone deleted is left as a fragment (checked
    on @y/y 14.0.0-rc.31). On return:
    - **only others changed something:** their changes are applied, and a
      "While you were away" list of files with their diffs stays until
      dismissed;
    - **only you did:** your edits are sent;
    - **both, after less than about 10 minutes offline, and the merge
      window's wand settles every change:** the result is applied, and a
      toast names the files with **Review**;
    - **otherwise:** the merge window (incoming, result, mine) opens with
      the wand ready, and **Apply** sends the result as ordinary edits, so
      what others type meanwhile still combines.
  - **Review after an automatic merge:**
    - At the merge, the device records each spot the wand decided: Yjs
      relative positions at both ends, the base, mine and incoming text
      there, and the wand's choice. It keeps them, and the offline version,
      until the list is dismissed or the next version or commit is made.
    - The toast fades; its list stays under the header's Saved or +N.
    - Review opens the merge window on the files as they are now: the
      result is the current text, everything anyone typed since included;
      incoming is the current text without your offline edits, and mine
      the current text without theirs. Only the recorded spots are choices,
      and everything outside them stays as it is.
    - A spot nobody touched since flips cleanly. A spot edited since is
      marked so; taking a side there replaces it, and the window shows the
      later text that goes.
    - **Undo merge** drops every offline spot of yours at once, so the
      changes can be taken back by hand from the right. Each choice is an
      edit of the person's own, so undo works.
- **Review:** the server writes review entries and signs who wrote them, as
  [../review/plan.md](../review/plan.md) describes. This comes before any
  link lets in people outside the project.

### Storage backends

```ts
interface StorageBackend {
    readonly kind: 'cloud' | 'github';
    readonly branches: boolean;                     // false for cloud
    heads(since?: string): Promise<{ heads: Map<string, CommitRef>; tag: string } | null>;
    /** Paths with their blob ids, sizes and modes; no contents. */
    readTree(commit: CommitRef): Promise<Tree>;
    readBlob(blob: BlobRef): Promise<Uint8Array>;
    /** Stores blobs by hash; storing one twice is a no-op. */
    putBlobs(blobs: readonly Uint8Array[]): Promise<BlobRef[]>;
    /** Commits `changes` on `branch` only if its head is still `parent`; otherwise reports the head it found. */
    commit(branch: string, parent: CommitRef, changes: readonly Change[], meta: CommitMeta): Promise<CommitRef | { conflict: CommitRef }>;
}
```

- **Cloud:**
  - Blobs are R2 objects named by their git blob id, as Papers already keys
    files since papers #145, so a commit stores only the files it changed,
    and the shared merge and a move between backends use one id. A tree is
    a JSON listing in R2, and a commit a row in Postgres.
  - There is one branch.
  - **Saving** happens by itself (Ambrus, 2026-12-21). The header says
    Saved, or Offline · kept on this device; there is no Commit button and
    no "ahead N".
  - **Versions** are commits underneath, and the room writes them: it hashes
    the files, stores the changed blobs and adds the commit on the head it
    last saw.
    - The room saves a version once per session: when everyone has left or
      after 10 minutes without edits, at most once an hour, and only if the
      files changed. Its authors are everyone who edited since the last one.
    - **Save version** in History saves one now, with an optional name.
      Submit and Publish each save one too, and the room's alarm saves one
      when an exam closes.
    - Restoring a version is an edit in the room that makes the files match
      it, so the person who did it can undo it; nothing is rewound.
    - Moving to GitHub pushes versions as commits: a named one with its name
      as the message, an automatic one as "Edits on <date>".
  - The room's 5-minute backup overwrites one object per room.
  - Files over 25 MiB, which Workers static assets refuse, are served from
    R2 through a Worker; this includes the largest pack and engine files.
- **GitHub:**
  - Commits go through GitHub's Git Data API with the user's token, and are
    never forced.
  - New heads arrive by webhook, and rooms in use check with ETag requests
    on open and about once a minute.
  - When a webhook reports a merged pull request, its branch's unresolved
    threads move to the target branch's room. Moving is idempotent, keyed by
    the pull request.
- **Shared by both:**
  - one three-way merge of an outside change into the room, starting from
    Papers' `lib/model/merge.ts`, its blob store and its merge window;
  - the outbox, and the "ahead N" display of GitHub projects;
  - one conflict view.

  The same merge handles pushes from the CLI or desktop IDE and new starter
  versions.
- **Changing backend:**
  - cloud → GitHub: push the history to an empty repository;
  - GitHub → cloud: import the latest commit.

  Rooms are keyed by project id, so a change of backend keeps everyone's
  working copy: GitHub → cloud keeps the default branch's room.

### Courses and assignments

Designed in
[Projects and assignments](https://claude.ai/artifact/XoUATbUw2Pyf4qAo2ZxCnd).

- **A project is what anyone makes:** a paper, a scratch, something
  personal, a teacher's source, a student's copy. Most projects have no
  assignment.
- **An assignment points at a release of a source project.** Releases
  belong to the project, so one source serves a practice assignment, an
  exam and next year's course without publishing twice. An assignment follows
  the newest release; pinning one release is an advanced setting, for
  freezing it.
- **An assignment keeps only course facts:** course edition, title, position,
  `available_after`, `deadline`, `closes_at`, feedback setting, team or
  individual. Copying it to a new course edition points at the same source.
- **Course staff reach projects through assignments.** A course never
  owns a project. Staff of a course edition, owners and assistants alike,
  get write on the sources of its assignments (drafts included) and on its
  student projects. This is computed by `core.extra_access` when access is
  checked, never copied into grants, so a staff change applies at once and
  deleting the assignment ends it. A co-author outside the course gets an
  ordinary grant.
- **Naming a source in an assignment takes the right to add people to it:**
  owner of the project (admin on GitHub) and staff of the course edition.
  Nobody can pull another person's project into a course to read it.
- **No registry of sources:** a source is shared only through its own grants
  and course staff.
- **A project that an assignment uses** cannot be deleted, only
  transferred, so a teacher leaving does not break a course.
- **A student project takes its rules from the release,** never from its
  own files:
  - the room, Submit and grading read `yukibana.json` from the release it is
    based on;
  - the room refuses a student's updates that create, edit or delete
    `yukibana.json`, `yukibana.source.json` or a path the release marks
    read-only;
  - grading runs the teacher archive's config and tests against the
    student's other files;
  - staff can edit anything in it.
- **The description is one file,** named in `yukibana.source.json`:
  `README.md` by default, or a `.typ` or `.tex` file, and every client shows
  that file first. Markdown renders with KaTeX math. Typst and LaTeX are
  compiled once, at Publish, with Papers' engines, and shown in Papers' PDF
  viewer. Revisit Typst when its HTML export is stable.
- **Questions are files:** a question file in the source and an answers file
  in the student project. The question format (a
  visual editor, or code) is designed later; nothing in the model may assume
  an assignment is only code.
- **Authoring is fully online, for every language.** The editor highlights
  far more languages than Light compiles; only language support, Run and
  Check need a pack. For a language without one, tests run in CI or with the
  CLI, as today.
- **Grading happens once, after the deadline,** started by the teacher.
  Students run the visible tests themselves while they work. When a new
  release reaches the assignment, or only its hidden tests change, results
  from before it are marked as possibly outdated.
- **Submitting needs a connection.** Editing works offline; Submit does not,
  so the server's time decides every deadline.
- **Students see an assignment from `available_after`,** as today
  (`app.project_open`): before that they see nothing of it, title included.
  Its description is a file of the source project, so before then only that
  project's members and course staff can read it.
- **Exam mode is a setting of the assignment,** never of a project: the
  same source can be an exam in one assignment and practice in another. It
  gets no lockdown in the browser, which Light cannot enforce; proctoring is a
  separate tool.

### Data model

New tables go in a `core` schema that Papers alone can deploy. The existing
education tables stay in `app`. That keeps today's migrations, policies and
`app.*` functions as they are.

| Table | Fields | Notes |
|---|---|---|
| `core.account` | id (= `auth.users.id`), display name, avatar, platform admin flag | `app.app_user` keeps the teacher role and the GitHub login |
| `core.repository` | id, title, backend (`cloud` \| `github`), created_by, archived_at, GitHub repository and owner ids | Prose and the interface call it a project. No product and no language is stored: the workbench reads both from the files (below) |
| `core.grant` | repository, account or link, role (`owner`, `write`, `comment`, `read`), expiry | Named grants only; core knows no teams or editions |
| `core.anonymous_grant` | repository, account, role, pseudonym, link, expiry | Never selectable by an owner: security-definer functions return a label and a grant id |
| `core.access(repository, account)` | function | The highest role from grants, from GitHub, and from `core.extra_access`, which the education migrations redefine: course staff get write on their assignments' sources and student projects, team members on their team's; Papers alone leaves it empty |
| `core.member_activity` | repository, account, last_opened_at | The home page's recent projects, across products; readable by its own account only, and not written for anonymous identities |
| `core.share_link`, `core.pseudonym` | as in the review plan | |
| `core.commit` | id, repository, parent, authors, message (empty for an automatic version), created_at, tree key | Cloud backend only; the interface calls it a version |
| `core.github_connection` | account, encrypted user and refresh tokens, verified installations | |
| `app.assignment` (renamed from `app.project`) | + `source_repository`, + `team_based`, − `kind` | The teacher's source: cloud or GitHub. Follows the source's newest release |
| `app.assignment_pin` | assignment (unique), release | Only for a pinned assignment, so no column is nullable |
| `app.release` (from `app.project_release`) | repository, commit, label, starter and teacher archives, compiled description | Belongs to the source project, so every assignment using it sees it. Published from Light, or from the tag Action as today |
| `app.repository_link` (existing) | binds a GitHub repository to a source project | Its CI publishes releases for every assignment using that source |
| `app.team`, `app.team_member` | | Group assignments |
| `app.student_repository` | assignment, owner (account or team), repository, template release | Unique per (assignment, owner): the first member to open it creates it |
| `app.submission` (existing) | + `commit`, + `team` | Still append-only, still timed by the server |

**Migrations:** core migrations in `db/core/`, education migrations in
`db/edu/`. A script lays them out in one ordered folder for the Supabase CLI:
both sets for our deployment, only core for Papers alone.

## Light

- **Scratch mode:** unchanged, at `light.yukibana.dev/#project=…`, with Save
  to cloud.
- **Project mode,** at `/r/<project id>` (plus `/<branch>` on GitHub):
  - **Files:** a `Y.Doc` kept in Light's IndexedDB and synced with the room,
    with `Y.Text` for text files and binary files stored by hash, over the
    one socket per device.
  - **Editor:** the Monaco binding Papers already has
    (`apps/web/src/lib/editor/y-binding.ts`), moved to `collab-client` and
    ported to Yjs 14 in phase 2. y-monaco has no version for Yjs 14.
  - **Undo:** Yjs undo, which only undoes your own changes, replaces the
    multi-file undo in `workspace-edits.ts`.
  - **Language pack:** read from the files, never stored: the `kind` in
    `yukibana.json` where there is one, otherwise the files' extensions.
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
    setting, never a page parameter. Light is not embedded in other sites,
    so the in-page `workerTransport` remains only for tests, if at all.
  - **Opened with the page**, in parallel with Monaco, so its load is hidden.
  - **A warm runner** for the open project's language only, started once
    its language server is idle and within a memory budget, and started
    again after each Run. JavaScript first.
  - **The page decides reuse,** never the worker. A worker in which project
    code ran is never given another run; only a compiler whose programs run
    in a nested worker it terminates is kept (Go, Haskell). Today the page
    keeps any runner that sends `reusable: true`, and JavaScript programs run
    in the runner's own worker, so a program can keep its runner and read the
    next run's files and stdin.
  - **Pools per project,** terminated when the project changes, and
    graded runs (hidden tests) in a frame of their own, closed after.
  - **The frame's CSP,** which its blob workers inherit: `connect-src 'self'`,
    `script-src 'self' blob:`, `worker-src 'self' blob:`. Packs fetch only
    from the run site.
  - **Storage:** the frame asks for persistent storage. If the run site's
    storage is refused or evicted, packs are downloaded again and the page
    says so.
  - **First visit:** the page hands the frame pack bytes it already has
    (checked by hash on arrival), so moving packs to the run site downloads
    nothing twice, and the open project's packs are prefetched.
- **Measured** (real app, JavaScript, Chromium, 15 ms added to every
  request): completion, hover and diagnostics are the same as in-page (105.6
  against 105.5 ms, 10.5 against 10.8 ms). Run to first output is 16 to
  19 ms with a warm runner, against 28 ms in-page today and 52 ms in the
  frame without one. The frame adds 0.1 to 0.3 ms per message and copies
  large buffers between processes (about 0.7 GB/s), so large data stays
  inside it: the debugger gets the compiled program from the runner
  directly, not through the page.
  - Starting the warm runner with the language server delayed the server
    (712 to 831 ms on a first visit), hence "once its server is idle".
  - Not yet measured: Firefox and Safari, a throttled CPU, a shaped network,
    Python, C++ and Rust, memory, and the run site's service worker. Hashing
    every pack read in JavaScript runs at about 120 MB/s (1.1 s for Miri), so
    the service worker hashes 1 MB chunks with `crypto.subtle` against a
    table of chunk hashes.
- **Offline:**
  - Light's service worker keeps the app and every opened project's
    files, as `verified-cache.ts` already checks them.
  - The run site has a service worker of its own, registered by the frame
    (partitioned under Light's site), serving the frame and the packs with
    the same check, its file table inlined in its script, because every
    program on that origin can write its Cache Storage. The frame page is
    hashed exactly as served and never served unchecked: a poisoned frame
    would receive every later worker's port.
  - "Make available offline" asks the frame to cache the language packs,
    because Light cannot write the run site's caches. Starters and every
    other project file stay in Light's origin, which programs cannot reach.
  - An expired login never blocks editing.
- **Courses:**
  - **Publish:** `starter.ts` and `@yukibana/client` replace `node:crypto` and
    `node:path` with web equivalents, so publishing builds both archives in the
    browser from a commit.
  - **Preview as student:** editable, kept only on the device or not at all,
    with Start over.
  - **Students:** they get a project made from the newest starter, and
    `readOnly` and `hidden` from the release's `yukibana.json` are enforced
    by the room. Submitting packs with the same code as the CLI.
  - **Descriptions:** the file `yukibana.source.json` names, as Markdown or
    as the PDF compiled at Publish.
- **Security:**
  - The execution frame trusts only an allowlisted embedder (its
    `frame-ancestors`, and the same list in its script), starts only `.js`
    files of its own `packs/`, and reads every worker reply as data.
  - The run site sends COEP `require-corp`, CORP `cross-origin` and no cookie;
    a host that cannot send headers cannot be the run site.
  - Light's main thread never runs project code; a test enforces this.
  - **The web preview moves to the run site:** a page its service worker
    serves from the files the page sends, instead of a `srcdoc` whose
    `data:` scripts would need Light's CSP weakened.
  - What a language server or runner sends is data from a project: markdown
    is rendered untrusted (Monaco's sanitiser, no command links) and the
    terminal shows text.
  - Light sends a strict CSP in its headers (`script-src 'self'`,
    `frame-ancestors 'none'`), so a signed-in Light cannot be framed.
  - Light's cached files stay checked by `verified-cache.ts`.

## Papers

- **New paper** opens a cloud project by default, without GitHub. Adding
  an existing GitHub repository stays available, and GitHub can be linked
  later.
- **The project home** lists recent projects from `core.member_activity`.
- **Editor:** Monaco, with the shared Yjs 14 binding from `collab-client`.
- **One workbench with Light** from phase 7: its engines, language server and
  PDF preview become packs run in the execution frame, and its content frame
  goes away.
- **Comments** live in the room. GitHub pull-request comments are shown
  alongside, and people with GitHub can reply.
- **Alone:** `apps/core` (sign-in, accounts, projects, the GitHub
  callback), the core schema, rooms, Papers and its content origin, a GitHub
  App of the deployer's own, and no education code. A lab that deploys it
  never sends its users through our cloud.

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
- **Opening:** `yukibana://` links open cloud and GitHub projects.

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
apps/      core, cloud, light, light-frame, papers, papers-content, rooms, ide, cli, action
packages/  design, client, config, collab-protocol, collab-room, collab-client, review-model, review-ui,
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

- **Import with history:** Papers' history is moved under `papers/`
  (`git filter-repo --to-subdirectory-filter papers`) and merged with
  `--allow-unrelated-histories`. Light's repository already keeps
  everything in `light/` and `.github/`, so it is merged as it is; a subtree
  prefix would make `light/light`.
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
- **Before:** merge or close the open pull requests of the three
  repositories, and close the November plan's issues it replaces
  (Yukibana #92 and #94).
- **Then:** move open issues (GitHub's transfer), archive the old
  repositories with a link, and drop the commit pin of `@yukibana/design` for
  a workspace link.
- **Exit:** all three products deploy from `main` of the monorepo, Light
  included, and the old repositories are read-only.

### 2. Shared packages

- **Extract from Papers without changing behaviour:**
  - `room-protocol` becomes `collab-protocol`;
  - `apps/room` becomes `apps/rooms` on `collab-room`;
  - `lib/room` becomes `collab-client`;
  - `lib/comments`, `lib/review` and the thread model become `review-model`
    and `review-ui`, for Monaco, which Papers and Light both use;
  - `lib/editor/y-binding.ts` becomes `collab-client`'s Monaco binding;
  - the project home, file tree, merge window and upstream changes become
    `workbench`, which Light adopts in phase 7.
- **Add the boundary test.**
- **Yjs 14:** the collab packages, Papers and the rooms move to one exact
  release candidate of `@y/y`, and the Monaco binding is ported to it.
  - Copies of stored Yjs 13 rooms are loaded and synced by Yjs 14 clients
    before any real room is touched.
  - A CI job builds against each new release candidate, and we report what
    breaks upstream.
  - `minimumReleaseAge` exempts `@y/*` only, so a fix we asked for
    can be taken the day it ships.
- **Exit:** Papers works as before, built from shared packages, on Yjs 14.

### 3. Accounts

- **Before:** release the IDE and CLI with the logout through
  `POST /api/auth/logout` (Yukibana #188), so released clients can sign out.
- **Core routes:** `apps/core`, mounted by the cloud.
- **Papers signs in through the cloud** as an OAuth client.
- **Sessions:** existing Papers sessions end once, and people sign in again
  with GitHub.
- **The Yukibana GitHub App** replaces both Apps, with the transition
  described above: server-side user tokens with a refresh lock, webhooks,
  and the cloud's design document updated.
- **Accounts and recent projects:** `core.account`, and
  `core.member_activity` filled on every named open.
- **Exit:** one account across Cloud and Papers, and one GitHub App.

### 4. Core projects and safe review

- **Data:** `core.repository`, `core.grant`, `core.anonymous_grant` and
  `core.access`. Every GitHub repository opened in Papers gets a row on
  first open, with roles from GitHub.
- **Rooms move to id names in the EU:**
  - A room for an old name is copied into the new one on first open: text
    log, review log, base files, `meta`, and the `writers` and `deletions`
    tables turned into Yjs 14 attributions, with each login mapped to its
    account's opaque id.
  - The old room is deleted once the copy has been confirmed.
- **Review hardening:** the server writes review entries, signatures, the
  presence table and schema, client ids bound to connections, and
  immediate removal.
- **Then share links:** named, and anonymous with pseudonyms.
- **Exit:** forged comments are impossible, links work, and the home page
  lists recent projects.

### 5. Cloud storage

- **Versions:** `core.commit`, commits in R2, the storage interface,
  automatic and named versions, and the shared merge and outbox.
- **Compaction:** epochs, the merge for a device on an older epoch, and
  checkpoints in parts.
- **Usage counted** in bytes per project and per account, for quotas
  later.
- **Papers:** New paper creates a cloud project by default; linking to
  GitHub and unlinking both work.
- **Backups:** the 5-minute backup goes to R2 for cloud projects.
- **Exit:** a paper can be written, shared, reviewed and restored to an
  earlier version with no GitHub involved.

### 6. Execution frame

Can start right after phase 1; it touches nothing but Light, and must ship
before Light holds a login.

- **First, today's bug:** the page decides runner reuse (above). This ships
  before anything else, in-page too, and need not wait for phase 1.
- **Before the phase:** test the frame's isolation and storage in Firefox and
  Safari (see Risks).
- **Runtime:** `WorkerFrame`, `RemoteWorker` and `frameTransport` in
  `@yukibana/runtime`, the frame's messages in `@yukibana/protocol`, and
  `light/frame/`, from the prototype.
- **Run site:** `light.yukibana.run` on its own Worker, with its headers,
  its CSP, the allowlist, and the packs served from there.
- **Run site service worker,** with the chunked verified cache, the frame's
  "cache this pack" request for Make available offline, and the web
  preview.
- **Light's headers:** its CSP and `frame-ancestors 'none'`.
- **Warm runners** for the open language; pools per project; the
  debugger takes the program from the runner inside the frame.
- **Tests:** the app's e2e for every pack through the frame, the cross-site
  checks (`check.mjs`), a program that tries to keep its runner, to connect
  elsewhere and to clear the caches, and `latency.mjs` against in-page in
  CI, with the delay it adds committed, which fails on a regression.
- **Exit:** no pack code runs on `light.yukibana.dev`, in Chromium, Firefox
  and Safari, online and offline, and Run and the language servers are at
  least as fast as before.

### 6b. Live scratch

Right after the execution frame, before accounts: it needs no `core` tables.

- **Light on Yjs:** the workspace, the shared Monaco binding, Yjs undo and
  presence, first used with a link room.
- **Link rooms:** `scratch:` rooms in the shared room service, the key check,
  owner actions, 7-day expiry by alarm, size caps, Turnstile on Share live.
- **Follow and Share output,** for lectures.
- **Test on Cloudflare** that one room fans out to 300 viewers (locally,
  workerd delivered to 300 sockets at 28 ms p95 and to 1,000 at 91 ms).
- **Exit:** a link opened in a meeting is co-edited, and each person runs it.

### 7. Project mode in one workbench

- **Login and sync** in Light's own origin: the OAuth client, the token in
  IndexedDB, the outbox and the room socket (one per device, which Papers
  then adopts).
- **Editor:** Light on `workbench` from phase 2, with the Yjs workspace from
  6b, binary files, `/r/<id>`, syntax highlighting for languages without a
  pack, and Save to cloud from scratch and live scratch.
- **Papers' engines as packs:** LaTeX, Typst, the LaTeX language server and
  the PDF preview run in the execution frame, so one run site serves both,
  and Papers alone is the workbench with document packs.
- **Review:** `review-ui`, as in Papers, so Light gets the same comments and
  suggestions.
- **Offline:** the "Make available offline" control.
- **Exit:** a Light project can be created, co-edited, reviewed and run
  online and offline, saved by itself in the cloud or committed to GitHub,
  and scratch is unchanged.

### 8. Courses in Light

- **Data:** `app.project` renamed `app.assignment`, releases moved to the
  source project, `app.assignment_pin`, `core.extra_access` for course
  staff. Today's assignments, releases and submissions in Cloud and Papers
  may be discarded; they are migrated only where that is little work and not
  hacky (releases map one to one; submission archives become commits).
- **Teachers:** New assignment creates a source project (cloud or GitHub)
  from a template, a form for `yukibana.source.json`, Check, Publish from
  Light, Preview as student, and assigning one release to several
  assignments. Grade after the deadline, once, with each student's project
  in a frame of its own; exam mode per assignment.
- **Rooms of student projects** refuse students' changes to protected
  paths.
- **Students:** projects from starters, Submit from Light (online only),
  pulling in a new starter through the merge, and test results marked as
  possibly outdated after a new release.
- **Teams** for group assignments.
- **Typst and LaTeX descriptions,** compiled at Publish, come with this
  phase or after it: Markdown descriptions are enough for its exit.
- **Exit:** a whole assignment runs from creation to grading without GitHub
  and without the desktop IDE.

### 9. Desktop IDE live editing

- The backend joins rooms, keeps disk in step, and opens projects through
  `yukibana://`.
- **Exit:** Light, Papers and the desktop IDE edit one project together.

### Later

- **Grading on the server,** so grading never needs a teacher's browser or
  laptop.
- **Quotas and abuse reports** for free projects and links. Storage
  counts bytes per project and per account from phase 5, so caps can be
  added later without touching stored data.
- **Questions:** the question file's format, its editor, and grading of
  answers files.
- **Structured peer review of snapshots:** rounds, allocation, release, staff
  feedback, self-assessment. See
  [../review/peer-review-research.md](../review/peer-review-research.md).
- **Yjs 14's suggestions:** its attributed and suggestion documents, which
  could carry suggestions as tracked changes. Suggestions stay
  server-written review operations until then (see the review plan).
- **A kit for deploying Papers alone,** around `apps/core`.
- **Self-hosting outside Cloudflare:** S3 adapters, a Node host for the
  rooms, and tested export and restore.

## Costs

The target is under $100 a month for 1,000 students. The performance review
estimates $31 to $52, and $60 to $80 with heavy co-editing:
- Workers Paid ($5).
- Durable Objects, which stay at a few dollars while rooms hibernate and
  batch. What they bill is rows written, and checkpointing keeps that to at
  most about 360 an hour per active room.
- R2 for commits, releases and submissions: a few dollars, since blobs are
  stored once by hash.
- Supabase Pro ($25), plus SMTP for email codes.

Measure the rooms before relying on these numbers: their `usage` table
counts rows written, not bytes.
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
| The frame's isolation and storage in Firefox and Safari: `allow="cross-origin-isolated"` (stdin), a service worker in a cross-site frame, partitioned storage, and whether a cross-site frame gets its own process at all | 6 | Measured in Chromium only: test both before the phase starts, and before Light holds a login; without isolation, programs see end of file on stdin, as on a page that is not isolated |
| A program sends hidden tests or another project's files elsewhere | 6, 8 | The frame's CSP, runners never reused after project code, pools per project, a frame per graded project |
| Yjs 14 changes or breaks between release candidates | 2 | One wrapping package, exact pins, a CI job per release candidate, fixes contributed upstream; stored rooms tested from copies |
| Owners learn who is anonymous from grants, activity or a refused grant | 4 | Anonymous grants owners cannot select, no activity for them, and owner actions that answer the same whoever they name; part of the frame-inspection test |
| Server-side GitHub user tokens are a larger target than the fifteen-minute cookie | 3 | Encrypted with a key only the Worker holds, refresh under a lock, deleted on disconnect, client tokens that cannot read them |
| A second process per tab for the frame (memory on low-end laptops) | 6 | Measure; one frame per tab, kept for the tab's life |
| A project's content reaching Light's origin through what a server or runner sends (hover markdown, terminal links) | 6 | Untrusted rendering everywhere, a strict CSP, and a test with hostile server output |

## Decisions

- `Yukibana-Ed/Yukibana` is the monorepo's home, and Light deploys from it
  after phase 1 (Ambrus, 2026-12-14).
- No language kind is stored for a project; it is read from its files
  (Ambrus, 2026-12-14).
- Only people with write access show a cursor (Ambrus, 2026-12-14).
- Light is not embedded in other sites (Ambrus, 2026-12-11).
- Live scratch: no sign-in to share live, 7 days without edits, no snapshots
  stored by the server, rooms checkpoint instead of logging every update,
  separate edit and view links (Ambrus, 2026-12-14).
- Assignments point at releases of a source project, newest by default,
  pinned only to freeze one; one source serves many assignments (Ambrus,
  2026-12-14).
- `app.project` becomes `app.assignment`; the interface says project for
  repositories and assignment for course work (Ambrus, 2026-12-14). Prose
  says project too, and repository only for GitHub's and git's own
  (Ambrus, 2026-12-21).
- Course staff, owners and assistants alike, can edit course content; a
  source joins a course only by someone who could add people to it; no
  registry of sources (Ambrus, 2026-12-14).
- Students gain nothing from config files in their project (Ambrus,
  2026-12-14).
- A description is one file in Markdown, Typst or LaTeX, shown the same way
  whichever it is (Ambrus, 2026-12-14).
- Questions are a file in the source and answers a file in the student
  project, in a format designed later (Ambrus, 2026-12-14).
- Online editing covers every language, with or without a pack (Ambrus,
  2026-12-14).
- No exam lockdown in Light; proctoring is separate (Ambrus, 2026-12-14).
- Light and Papers become one workbench, as Ambrus suggested (2026-12-14).
- Grading waits; when it comes, the teacher grades once after the deadline.
  Results from before a new release or a change to hidden tests are marked
  as possibly outdated. Submitting needs a connection. Exam mode is set per
  assignment (Ambrus, 2026-12-14).
- Today's data in Cloud and Papers may be discarded; migrate only where it is
  little work and not hacky (Ambrus, 2026-12-14).
- No quotas or abuse handling yet, as long as they are easy to add later
  (Ambrus, 2026-12-14).
- Who is here lists everyone in the room, readers included (anonymous ones
  by pseudonym), so people can tell when someone is watching; only writers
  show a cursor (Ambrus, 2026-12-21).
- Live scratch is needed for Light's code in the first version, not for
  Papers; Papers documents get it only because the workbench is one
  (Ambrus, 2026-12-21).
- Typst and LaTeX descriptions are not needed in the first version, as long
  as they work at some point (Ambrus, 2026-12-21).
- Cloud projects save by themselves: no Commit and no push to commit, a
  Save version with an optional name, and a version the room saves once per
  session (Ambrus, 2026-12-21).
- Room documents are compacted from time to time (Ambrus, 2026-12-21).
- Coming back online is a merge the person knows about: received changes
  are listed, a short absence without conflicts merges by itself with a
  toast and Review, and anything else opens the merge window (Ambrus,
  2026-12-21).

## Decided by Claude, for Ambrus to revise

Ambrus asked on 2026-12-14 for reasonable choices so the work can start.
Each can be changed later without redoing a phase.

1. **Exam mode** (per assignment): students cannot add people, make share
   links or go live on their project, and a new release reaches them only
   when the teacher sends it. Practice assignments restrict nothing.
2. **Released clients through the rename:** the database says assignment
   from phase 8, but the API keeps its project routes and the CLI its
   `project` words as aliases until an IDE and CLI release uses the new
   ones; the aliases go only after that release.
3. **Deleting an account:** its own projects follow the 30-day purge.
   Its student projects and submissions stay with their course edition,
   shown under "deleted account", until staff delete the edition. A source
   an assignment uses passes to that course edition's owners.
