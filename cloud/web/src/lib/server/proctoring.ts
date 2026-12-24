/** Proctoring: an exam with telemetry and the collector's exam session for
 *  it (docs/exams/design.md, "Flows": Mark ready, Changes, Close,
 *  Dashboard; docs/exams/plan.md, R4).
 *
 *  The collector is told about an exam in one place, `syncCollector`, which
 *  every action that changes what the collector holds calls after its write
 *  has committed: marking the exam ready (which makes the session), its
 *  dates (from the Exam tab or the project's Settings), Start now, Delay
 *  by…, participants, extra time, start shifts, the title, and closing it
 *  (which ends the session). It reads the exam as it is now and sends the
 *  whole of it, never a piece, so a call that failed is made good by the
 *  next one, or by Retry on the Exam tab. What it reads and stores goes
 *  through the database as the member of staff who acted: the database
 *  decides who may (`app.set_exam_session`, `app.record_exam_sync`, staff
 *  only, audited); what the collector is sent is decided in #lib/proctoring.
 *
 *  Every function here does nothing, and shows nothing, where proctoring is
 *  not configured (`ctx.collector` null).
 */

import type { ExamSessionApi } from '@yukibana/telemetry-protocol';
import type { ExamSettings } from '@yukibana/config/exam';
import type { Claims } from '#lib/claims.ts';
import type { ProjectId, UserId } from '#lib/ids.ts';
import { trustId } from '#lib/ids.ts';
import { collectorStepOf, createRequestOf, editRequestOf, titleOnly, type ExamSnapshot, type RosterEntry } from '#lib/proctoring.ts';
import type { ExamSettingsRow } from '#lib/exams.ts';
import { report } from '#lib/report.ts';
import { asUser, type Tx } from './db';
import { CollectorConflict, CollectorError, type Collector } from './collector';
import { publicKeyOf, signLaunchToken, signStudentToken, studentClaimsOf, studentTokenUseful } from './exam-token';
import type { Context } from './context';
import type { TelemetryConfig } from './env';

/** The collector and the key, when proctoring is configured. */
function proctoringOf(ctx: Context): { readonly collector: Collector; readonly telemetry: TelemetryConfig } | null {
    return ctx.collector === null || ctx.config.telemetry === null ? null : { collector: ctx.collector, telemetry: ctx.config.telemetry };
}

/** The exam of `project` as the caller (staff) reads it to tell the
 *  collector, in one transaction so the roster and the revision agree; null
 *  when the project is no exam or the caller cannot read it (the `exam`
 *  policy: staff only). A participant's name is their full name, else their
 *  GitHub login, else their enrolment's address. */
export async function examSnapshot(tx: Tx, project: ProjectId): Promise<ExamSnapshot | null> {
    const [x] = await tx<
        { revision: string; title: string; telemetry: boolean; ready_at: Date | null; closed_at: Date | null; session_ref: string | null; start: Date; closes_at: Date }[]
    >`
    select x.revision::text as revision, p.title, x.telemetry, x.ready_at, x.closed_at, x.session_ref, p.available_after as start, p.closes_at
    from exam x join project p on p.project_id = x.project_id
    where x.project_id = ${project}`;
    if (x === undefined) return null;
    const participants = await tx<{ user_id: string; name: string; start: Date; deadline: Date; closes_at: Date }[]>`
    select ep.user_id, coalesce(nullif(u.full_name, ''), u.github_login, en.email, ep.user_id::text) as name, w.start, w.deadline, w.closes_at
    from exam_participant ep
    join exam x on x.project_id = ep.project_id
    left join app_user u on u.user_id = ep.user_id
    left join enrollment en on en.edition_id = x.edition_id and en.user_id = ep.user_id
    cross join lateral app.exam_window_for(ep.project_id, ep.user_id) w
    where ep.project_id = ${project}
    order by ep.user_id`;
    return {
        revision: Number(x.revision),
        title: x.title,
        telemetry: x.telemetry,
        readyAt: x.ready_at,
        closedAt: x.closed_at,
        sessionRef: x.session_ref,
        start: x.start,
        closesAt: x.closes_at,
        participants: participants.map((p): RosterEntry => ({ userId: p.user_id, name: p.name, start: p.start, deadline: p.deadline, closesAt: p.closes_at })),
    };
}

/** What `syncCollector` did. */
export type SyncOutcome =
    /** Nothing to tell: proctoring is off, the project is no exam, the exam
     *  has no telemetry or is not ready yet. */
    | { readonly kind: 'none' }
    /** The collector made the exam session (or answered the one it had
     *  made), and it is stored. */
    | { readonly kind: 'created'; readonly sessionRef: string }
    /** The collector accepted the exam as it is. */
    | { readonly kind: 'synced'; readonly sessionRef: string }
    /** The call failed; `why` is the sentence, already reported. The exam is
     *  as staff left it; the Exam tab says proctoring is not set up or out of
     *  date, and offers Retry. */
    | { readonly kind: 'failed'; readonly why: string };

/** Brings the collector in step with the exam of `project`, as the caller
 *  (staff), after a write that may have changed what it holds:
 *  - a ready exam with telemetry and no session yet gets one (`POST`,
 *    idempotent on the project's id, so retrying is safe), stored with
 *    `app.set_exam_session`;
 *  - an exam with a session gets the whole of it again (`PATCH`, #lib/proctoring
 *    `editRequestOf`): roster, times and title, or for a closed exam its
 *    title and an end now; after the session's end the collector takes only
 *    a title (409 otherwise), which is then sent alone;
 *  - the revision the collector accepted is recorded (`app.record_exam_sync`),
 *    so the Exam tab can tell when it is behind.
 *
 *  Never throws: the write it follows has committed, and a collector that is
 *  down must not make it look as if it had not. A failure is reported and
 *  answered as `failed`. Two calls that cross may reach the collector in
 *  the wrong order; the later revision is then recorded although the
 *  collector holds the earlier one, until the next change or Retry. */
export async function syncCollector(ctx: Context, claims: Claims, project: ProjectId, now: () => Date = () => new Date()): Promise<SyncOutcome> {
    const p = proctoringOf(ctx);
    if (p === null) return { kind: 'none' };
    try {
        const x = await asUser(ctx.sql, claims, tx => examSnapshot(tx, project));
        if (x === null) return { kind: 'none' };
        const step = collectorStepOf(x);
        if (step === 'none') return { kind: 'none' };
        if (step === 'create') {
            const made = await p.collector.create(createRequestOf(project, x, publicKeyOf(p.telemetry.signingKey)));
            await asUser(ctx.sql, claims, tx => tx`select app.set_exam_session(${project}, ${made.id}, ${made.websocketURL}, ${made.dashboardURL}, ${x.revision})`);
            return { kind: 'created', sessionRef: made.id };
        }
        const session = x.sessionRef as string;
        const body = editRequestOf(x, now());
        try {
            await p.collector.edit(session, body);
        } catch (e) {
            // After its end the collector takes a title and nothing else: send that alone.
            if (!(e instanceof CollectorConflict) || Object.keys(body).length === 1) throw e;
            await p.collector.edit(session, titleOnly(x));
        }
        await asUser(ctx.sql, claims, tx => tx`select app.record_exam_sync(${project}, ${x.revision})`);
        return { kind: 'synced', sessionRef: session };
    } catch (e) {
        const why = e instanceof CollectorError ? e.message : e instanceof Error ? e.message : String(e);
        report('proctoring', `project ${project}: ${why}`);
        return { kind: 'failed', why: e instanceof CollectorError ? why : 'the registry could not store what the collector answered; the Worker log says why' };
    }
}

/** The collector's status of exam session `session`, for the Exam tab: its
 *  state and how many of its students are connected, or the sentence that
 *  says why there is none. Never throws, so a collector that is down never
 *  fails the page; null where proctoring is off. A read only. */
export async function sessionStatus(ctx: Context, session: string): Promise<{ readonly status: ExamSessionApi.Status } | { readonly error: string } | null> {
    if (ctx.collector === null) return null;
    try {
        return { status: await ctx.collector.status(session) };
    } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        report('proctoring', why);
        return { error: why };
    }
}

/** The address that opens the dashboard of the exam of `project` for the
 *  caller: the session's `dashboardURL` with `#token=` a launch token signed
 *  for them (`iss` `issuer`, the registry's canonical origin). The database
 *  decides that they may and audits it (`app.open_exam_dashboard`, staff
 *  only). A fragment, so the token reaches the dashboard's script and no
 *  server's log.
 *
 *  Throws the database's refusal: 42501 for a caller who is not staff (or a
 *  project that is no exam), 23514 for an exam without a session; and an
 *  Error where proctoring is off. */
export async function dashboardLaunch(ctx: Context, claims: Claims, project: ProjectId, issuer: string, now: Date = new Date()): Promise<URL> {
    const p = proctoringOf(ctx);
    if (p === null) throw new Error('proctoring is not configured');
    const launch = await asUser(ctx.sql, claims, async tx => {
        const [r] = await tx<{ session_ref: string; dashboard_url: string; user_id: string; name: string }[]>`
      select session_ref, dashboard_url, user_id, name from app.open_exam_dashboard(${project})`;
        if (r === undefined) throw new Error('app.open_exam_dashboard returned no row');
        return r;
    });
    const token = await signLaunchToken(p.telemetry.signingKey, { issuer, staff: trustId<UserId>(launch.user_id), name: launch.name, examSession: launch.session_ref, now });
    const url = new URL(launch.dashboard_url);
    url.hash = `token=${token}`;
    return url;
}

/** The `telemetry` block of a participant's settings, from their row of
 *  `app.exam_settings_for`: the exam session's student endpoint and a fresh
 *  token for them (`sub` the caller, `aud` the session, valid from five
 *  minutes before their own start to fifteen after their own close, which
 *  is capped at the moment staff closed the exam), and when it expires.
 *  Null where proctoring is off, when the row has no session (no telemetry,
 *  not ready, or the collector has not made it yet), and once the token
 *  would already have expired. */
export async function studentTelemetry(ctx: Context, claims: Claims, row: ExamSettingsRow, issuer: string): Promise<ExamSettings['telemetry']> {
    const p = proctoringOf(ctx);
    if (p === null || row.session_ref === null || row.websocket_url === null) return null;
    const input = { issuer, student: trustId<UserId>(claims.sub), examSession: row.session_ref, start: row.start, closesAt: row.closes_at, now: row.server_time };
    if (!studentTokenUseful(studentClaimsOf(input), row.server_time)) return null;
    const { token, expiresAt } = await signStudentToken(p.telemetry.signingKey, input);
    return { websocketURL: row.websocket_url, token, expiresAt: expiresAt.toISOString() };
}
