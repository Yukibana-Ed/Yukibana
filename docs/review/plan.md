# Review: what is built now

2026-12-10. The research behind this page is
[peer-review-research.md](peer-review-research.md).

## Decision

Built now: **live review in rooms**, shared by Papers and Light. People comment,
reply, react and suggest replacements on the live branch, alongside its
writers. Reviewers can be invited by link, under their name or anonymously.

Deferred: **structured review of frozen snapshots**. That covers peer review
rounds, reviewer allocation, release dates, feedback only the author and staff
see, self-assessment and the revision loop. The research report keeps that
design. It builds on two parts of the design below: review entries written
only by the server, and signatures. A snapshot review is stored outside the
room, so room threads need no target or audience field for it.

## A review of the research report

1. **Today anyone who can comment can write as anyone.**
   - The room applies a review-document update from any connection with
     comment access without checking it (`receiveYjs` in
     `papers/apps/room/src/core.ts`).
   - A thread is a JSON value in the `threads` map, and its `author`, `when` and
     `reactions` are written by the client (`Comment` in
     `papers/apps/web/src/lib/model/types.ts`).
   - So a commenter can post under someone else's name, rewrite or delete any
     thread, and add or remove anyone's reactions.
   - That was tolerable among co-authors who all have GitHub access to the
     repository. It isn't with people invited by link, and it breaks anonymity
     both ways: an anonymous reviewer could sign as the owner, and a named one
     could post as "Reviewer 2". The report missed this, and it is the first
     thing to fix.
2. **Anonymous comments can live in the room; restricted ones can't.**
   - The report says anything anonymous must stay out of the room. That holds
     for comments with a restricted audience (staff only, author only), because
     Yjs sends everything to everyone.
   - It doesn't hold for a reviewer's anonymity. If the server signs every
     review entry, and the room never holds an anonymous person's account,
     pseudonymous comments are safe in the room. The design below does that.
3. **Only reviewers can be anonymous, not authors.** An anonymous reviewer
   joins the author's room and sees the repository, its owner, who wrote which
   text and the commit history. Hiding the author is the deferred snapshot
   path (a view of the files alone).
4. **Anonymity among few people is thin.** If only one person received the
   link, the owner knows who it is. All the product can promise is that it
   never reveals the account.
5. **Learning value.** The evidence supports structured review rounds with
   revision. Live review has no direct evidence as a learning tool. That's fine
   for Papers and for co-editing, but for courses the deferred part is where
   the learning value lies, so the seams below matter.
6. **Scope.** The report's 13 dimensions describe the whole space. Live review
   needs three: role (comment and suggest, or write), identity (named or
   anonymous), and sign-in (required).
7. **Sources to recheck before relying on them.** The product status claims
   (GitHub Classroom shut down in August 2026, Live Share dropped from Visual
   Studio 2026, Code With Me ending) and the Peerceptiv and FeedbackFruits
   details come from secondary sources. TU Delft Peer's features were read
   from strings in its web app.

## Design

Revised 2026-12-10 after a review for simplicity and correctness.

### Where comments live

- **Room threads:** comments, replies, reactions and suggestions are stored in
  the room's review document. That means Yukibana cloud (the room's storage)
  and a copy on each device.
- **GitHub threads:** on a repository with an open pull request, its review
  comments are fetched from GitHub. They are shown next to the room threads,
  and people with a GitHub account can reply from Yukibana. GitHub remains
  where those threads are stored. Today Papers can also post a new thread to
  GitHub (`post(…, target)` in `session.svelte.ts`); that stays a choice for
  people signed in with GitHub, and is not needed now.
- **Anonymous people** read GitHub threads but cannot post or reply there.
  GitHub would show their account.

### The server writes every review entry

- **Clients stop writing the review document.** They send operations instead:
  - post a thread (a suggestion is a thread whose comment carries a
    replacement);
  - reply;
  - edit or delete their own comment;
  - resolve or reopen;
  - add or remove their own reaction.
- **The room checks each operation and writes it**, stamping it with the
  connection's signature and the server's time.
  - Clients keep syncing the review document over Yjs to read it, offline
    copy included, but their updates to it are refused, as text updates from
    commenters are today.
  - The body is checked on the server: size, and the comment Markdown schema.
- **Who may do what:**
  - Only the signer edits or deletes a comment, or removes their own
    reaction.
  - The thread's author or a writer resolves it.
  - Accepting a suggestion is not an operation of its own. A writer edits the
    text, which records them as its author, and resolves the thread.
  - Yjs 14's suggestion documents are not used for this yet: they would let
    clients write review content directly, and would attribute it to
    whatever the client claims. See the platform plan's "Later".
- **Today the room refuses every control message from people without write
  access** (`receiveControl` in `core.ts`). Review operations are the
  exception: allowed with comment access, and counted against the person's
  usage budget.
- **Offline:** operations wait in the outbox and are stamped when the room
  receives them. One refused on arrival (its thread was deleted, or access was
  removed) is kept as a draft on the device.
- **Rejected alternative:** keeping writes in Yjs and checking each update
  against a copy of the document. It keeps the merging of comments, which
  hardly matters for comments, and needs the same rules expressed as diffs of
  JSON, which is harder to get right.

### Identity in the room

```ts
type Signature =
    | { readonly kind: 'named'; readonly account: string; readonly name: string }
    | { readonly kind: 'anonymous'; readonly id: string; readonly label: string };
```

- **Named signatures carry the account and display name, not a GitHub
  login.** People signed in by email code have no login.
- **The room never receives an anonymous person's account.** The app's Worker
  puts the pseudonym's id and label in the ticket. The room decides "own" by
  signature, so even a bug in the room cannot leak the account.
- **Names on cursors come from the room, not from presence.**
  - The room already knows which connection owns each presence client id
    (`awarenessOwners`). It sends every participant that client id →
    signature table.
  - Clients render names and colours from that table and ignore any name in
    the presence state, so nobody can show up as someone else.
  - The room also relays only a fixed presence schema (cursor, selection,
    idle) and drops every other field, so a client that still puts a login
    in presence (an old build, an offline copy) cannot reveal it.
  - Only writers show a cursor: the room drops the cursor and selection of
    every connection without write access (Ambrus, 2026-12-14).
- **Who wrote which text** comes from Yjs 14's attribution, computed by the
  room from the connection and stored as an opaque id per repository. Only
  writers write text, and anonymous identities never have write access.
- **Reactions and assignees store signatures.** A reaction from "Reviewer 2"
  is listed under that label.
- **Access levels:** a third level, `read`, joins `write` and `comment`.
  Readers see everything and send no operations.

### Pseudonyms

- **Storage:** `pseudonym(id, repository, account, label, created_at)`,
  unique per (repository, account). The account is null for a guest, if
  guests are ever added.
- **Labels:** "Reviewer N", numbered in the order people first joined, the
  same in every session, and in every branch of a GitHub repository. The order leaks a
  little (the owner may know whom they invited first), but presence timing
  leaks as much.
- **Administrators can see who a signed-in anonymous reviewer is**, for
  abuse. Administrators are the accounts with the platform admin flag, not
  course staff or repository owners. It takes an explicit operation, from a
  session and never from a client token, written to an audit log the owner
  cannot read. The owner and other participants never can.
- **Logs:** Workers logs never put a pseudonym's connection next to its
  account.
- **Guests:** none stored; nothing to reveal, and no IP address is logged
  next to a guest's pseudonym.
- **One identity per account per repository.**
  - An account that can reach the repository under its name (its own grant,
    or through a group such as course staff) cannot redeem an anonymous link,
    and the other way round.
  - Otherwise one person comments under two names, and presence timing links
    them.
  - The conflict is settled on the person's side, never the owner's: adding
    someone as a member, or to course staff or a team, answers the same
    whatever they hold. The person, on next opening, chooses which identity
    to keep; until then, the one they already had stays in use.
  - Anonymous grants live in a table owners cannot read, and
    `member_activity` is not written for them; the frame-inspection test
    covers these answers too.

### Links and removal

- **Storage:** `share_link(id, repository, role, identity, expires_at,
  revoked_at, created_by, secret_hash)`.
  - `role`: comment (which includes suggesting), or read.
  - `identity`: named or anonymous.
  - The link covers the whole repository. On a GitHub repository, the branch
    in the link is only where it opens.
  - Only the hash of the secret is stored.
- **Opening a link:**
  - Signed in: approve on a screen showing how you will appear (your name, or
    "Reviewer N").
  - Not signed in: any sign-in method, then the same screen.
- **Redeeming creates a grant:** (account, repository, role, identity,
  `link`).
  - Revoking a link stops new redemptions.
  - The grants it created are listed (named people by name, anonymous ones by
    label) and can be removed one by one.
  - A repository can have a named link and an anonymous link at once.
- **Removing anyone takes effect at once**, named or anonymous. Today access
  is checked only when a ticket is minted, and a connection may last an hour
  (`MAX_CONNECTION_MS`). The Worker therefore tells the room to close that
  signature's connections, and the next ticket is refused. Removing someone
  keeps their comments, under their name or label. The owner can delete them.

### Guests without sign-in: not now

Signing in takes under a minute with any method. A guest would cost more than
that saves:
- **No continuity:** a guest can't be notified of replies, and a guest who
  changes device or clears storage becomes a new reviewer.
- **No individual removal:** only revoking the whole link stops one guest.
  Their identity is a token on their device, and a leaked link lets anyone in.
- **Extra machinery:** rate limits by IP address, a CAPTCHA (Turnstile), and
  moderation.

If guests are ever needed, read-only guests come first: they create nothing to
moderate. Commenting guests would then be anonymous pseudonyms with a null
account, comment only, on an expiring link. Nothing above needs to change for
either.

### Branches

- **Only GitHub repositories have branches.** A repository stored in
  Yukibana cloud has one room and no branches.
- **On GitHub, each branch has its own room.** A new branch's room starts
  with no threads; the threads of the branch it came from stay where they
  are. That way a merge never shows the same thread twice.
- **Merging moves the unresolved threads to the target branch.**
  - **Detecting a merge:** the Worker already checks branch heads. A branch is
    merged when its pull request is merged, or when its head is contained in
    the target's head (GitHub's compare API).
  - **Moving the threads:** the Worker asks the target room to take the
    source room's unresolved threads, with their replies, reactions and
    signatures. The target room writes them like any other server-written
    entry.
  - **No duplicates:** moving is idempotent by thread id. A thread that
    already moved is removed from the source room, so a branch that goes on
    after the merge moves only its newer threads at the next merge.
  - **Where they land:** each moved thread is placed by its quote in the
    target file. If the quote is gone, it is shown on its file without a
    position, like a comment whose text was deleted.
  - **What stays behind:** resolved threads remain with the source room, and
    go when the branch is deleted.
- **Pseudonyms belong to the repository, not the branch,** so "Reviewer 2"
  keeps its label in the target branch.

### Tests

- A commenter cannot:
  - post as someone else;
  - edit or delete others' comments;
  - change others' reactions;
  - write the review document directly;
  - appear under another name on a cursor.
- No frame sent to any client contains an anonymous person's account, email
  or GitHub login. Check this by connecting as owner, writer, reader and
  another reviewer, and inspecting every frame: welcome, authors, presence
  table, review document and GitHub threads.
- Redeeming a link: signed in and signed out, the one-identity rule
  (including staff access through a group), expiry, and a revoked link.
- Removing someone closes their open connections, refuses their next ticket,
  and turns their queued offline operations into drafts.
- Merging a branch, twice: unresolved threads appear once in the target, by
  quote or on their file; resolved ones stay behind.

## Open decisions

1. Do people without write access appear in the list of who is here? They
   show no cursor (decided 2026-12-14).
