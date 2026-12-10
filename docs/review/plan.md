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
design. The seams listed below let it be added later without a migration.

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

### The server signs every review entry

- **Clients stop writing the review document.** They send review operations
  as control messages: post a thread, reply, edit their own, delete their own,
  resolve or reopen, react, suggest, and accept or reject a suggestion.
- **The room checks each operation, then writes it** with origin `server`,
  stamped with the connection's signature and the server's time. The review
  document becomes read-only for clients, the way the text already is for
  commenters.
- **Rules:**
  - Only the signer may edit or delete a comment.
  - The thread's author or a writer may resolve it.
  - A writer accepts a suggestion: the replacement becomes the writer's own
    edit, and the thread records who suggested it.
  - A reaction adds or removes only the reacting person's signature.
- **Offline:** operations wait in the client's outbox and are signed and
  timed when the room receives them. Drafts stay in the browser, as today.
- **Existing threads:** their `author` login becomes a named signature.

### Identity in the room

```ts
type Signature =
    | { readonly kind: 'named'; readonly login: string; readonly name: string }
    | { readonly kind: 'anonymous'; readonly id: string; readonly label: string };
```

- **The room never sees an anonymous person's account.** The app's Worker
  mints the ticket with the pseudonym's opaque id and label. The room checks
  "own" by signature, so even a bug in the room cannot leak the account.
- **Presence:** the room overwrites the person part of every presence state
  with the connection's signature (name or label, and colour). A client can't
  show up as anyone else.
- **Who wrote which text:** unchanged. Only writers write text, and anonymous
  identities never get write access.
- **Reactions, mentions and assignees** store signatures, not logins.
- **Notifications** to an anonymous reviewer are delivered to their account
  server-side. Notifications about them show the label.
- **GitHub export** never posts as an anonymous reviewer (a decision below).
- **Logs:** connection logs for anonymous people carry the pseudonym id. The
  mapping from pseudonym to account is in the database only.

### Pseudonyms

- **Storage:** `pseudonym(repository, account, id, label, created_at)`,
  unique per (repository, account).
- **Labels:** "Reviewer N" in the order people first joined, the same across
  sessions and branches, with a colour derived from the id.
- **One identity per account per repository.** An account with a named grant
  cannot redeem an anonymous link, and the other way round. Otherwise one
  person could comment under two identities, and presence timing would link
  them.
- **The owner can act without unmasking anyone:**
  - remove a reviewer, which revokes the grant behind the pseudonym and closes
    their connections at once;
  - delete their comments.
- **Removal must be immediate.** Today access is checked only when a ticket is
  minted, and connections close after an hour (`MAX_CONNECTION_MS`). Removing
  a reviewer needs a "close this signature's connections" call from the Worker
  to the room.

### Links

- **Storage:** `share_link(id, repository, branch?, role, identity, expires_at,
  max_uses?, revoked_at, created_by, secret_hash)`.
  - `role`: comment (which includes suggesting), or read.
  - `identity`: named or anonymous.
  - Only the hash of the secret is stored.
- **Opening a link:**
  - Signed in: an approval screen showing how you will appear, your name or
    "Reviewer N".
  - Not signed in: any sign-in method, then the same screen.
- **Redeeming creates a grant** (account, repository, role, identity). The
  link itself grants nothing.
  - Revoking a link stops new redemptions.
  - The grants it created are listed (named people by name, anonymous ones by
    label) and can be revoked one by one.
- **Several links at once:** a repository can have a named link and an
  anonymous link side by side.
- **Later, if needed:**
  - **Reviewer chooses:** the identity is picked on the approval screen.
    Cheap, because both modes exist.
  - **Without sign-in:**
    - The risks: no one is accountable, only revoking the whole link stops a
      guest, and a leaked link invites spam.
    - If it's ever added: comment only, a required expiry, rate limits, and a
      guest identity held in a token on the device.
- **Light:** the same flows run in the sync frame. Light's own origin never
  sees the account.

### Seams for the deferred snapshot review

These cost almost nothing now:
- Every thread carries a `target` (`live` for now).
- Every thread carries an `audience` that the room accepts only as `room`.
- Signatures are a type, not a login string.
- Review entries are written only by the server.
- Grants carry an identity mode.

### Tests

- A commenter cannot post as someone else, edit or delete others' entries,
  change others' reactions, or appear under another name in presence.
- No frame sent to any client contains an anonymous person's login, account
  id or email. Check this by connecting as owner, writer and another reviewer,
  and inspecting every frame: welcome, authors, presence, review document and
  notifications.
- Redeeming a link: signed in and signed out, the one-identity rule, expiry,
  maximum uses, and a revoked link.
- Removing a reviewer closes their open connections and refuses their next
  ticket.

## Open decisions

1. Can an administrator resolve a pseudonym to handle abuse? If so, only
   through an audited operation. "Never" means the owner's only tool is
   removing the reviewer.
2. GitHub export of anonymous comments: leave them out, or post them under the
   exporting person's account with the label?
3. May a named member also have an anonymous identity in the same repository?
   Recommendation: no.
4. Labels: "Reviewer N", or generated names?
5. Sign-in-free guests: defer until someone needs them?
