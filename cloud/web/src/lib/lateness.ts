/** When a submission is late.
 *
 *  A submission is late iff it arrived strictly after its author's deadline
 *  (in an exam, their own: start shift and extra time included). One
 *  exception: an automatic submission, which the IDE sends at the deadline
 *  itself and so always arrives a moment after it (saving, packing and
 *  uploading take a second or so), counts as on time while it arrives within
 *  `AUTO_SUBMISSION_GRACE_SECONDS` of the deadline (decided 2026-12-23).
 *
 *  The trigger is the client's claim, never checked: a student who sends
 *  `auto` by hand gains at most the grace, which is why it is short and not
 *  the close. An automatic submission retried for longer (the IDE was
 *  offline) is late like any other.
 *
 *  The queries that read lateness from the database (the project page's,
 *  the submissions listing) compare the same way in SQL, with this constant
 *  as their parameter; `isLate` is the rule for what the page has already
 *  loaded. */

/** How long after the deadline an automatic submission still counts as on time, in seconds. */
export const AUTO_SUBMISSION_GRACE_SECONDS = 60;

/** Returns `true` iff a submission received at `submittedAt`, sent as
 *  `trigger`, is late against `deadline` (null: no deadline, nothing late). */
export function isLate(submittedAt: Date, deadline: Date | null, trigger: 'manual' | 'auto'): boolean {
    if (deadline === null) return false;
    const grace = trigger === 'auto' ? AUTO_SUBMISSION_GRACE_SECONDS * 1000 : 0;
    return submittedAt.getTime() > deadline.getTime() + grace;
}
