import { error, fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { asUser, refusalOf } from '#lib/server/db.ts';
import { text, uuidIn } from '#lib/server/form.ts';
import { inviteLink } from '#lib/invite.ts';
import type { InviteId } from '#lib/ids.ts';
import { requireClaims, withContext } from '#lib/server/context.ts';

/** One row of the courses overview: an edition, or a course left with none (made before a course came with its first), in which case every
 *  edition field is null. `owners` are the owners' addresses as the roster has them, comma-separated; empty when nobody owns it. */
interface CourseRow {
    course_id: string;
    code: string;
    edition_id: string | null;
    label: string | null;
    title: string | null;
    archived_at: Date | null;
    owners: string;
    students: number;
}

/** Platform roles and every course. An admin makes teachers here, by address or by invite link, and finds any edition, which they manage
 *  on its own page: an admin is owner and staff of every edition.
 *  Returns everyone whose platform role is not `user`, every course and edition (`CourseRow`, by code, current editions first), every live invite (newest first, with how many accounts it has made teachers and the name of the admin who created it, or null
 *  when their profile has none), and the newest 50 rows of the audit log with each `subject` as JSON text. A 403 for
 *  anyone but an admin, decided by `app.is_admin`; the login page for
 *  nobody. */
export const load: PageServerLoad = async event => {
    const claims = requireClaims(event);
    return withContext(ctx =>
        asUser(ctx.sql, claims, async tx => {
            const [me] = await tx<{ admin: boolean }[]>`select app.is_admin() as admin`;
            if (me?.admin !== true) error(403, 'Admins only.');
            const staff = await tx<{ user_id: string; full_name: string | null; github_login: string | null; role: string }[]>`
        select user_id, full_name, github_login, role::text as role from app_user where role <> 'user' order by role, github_login`;
            const invites = await tx<{ invite_id: InviteId; label: string; uses: number; created_by: string | null; created_at: Date }[]>`
        select i.invite_id, i.label, i.uses::int as uses, coalesce(u.full_name, u.github_login) as created_by, i.created_at
          from teacher_invite i join app_user u on u.user_id = i.created_by
         order by i.created_at desc`;
            const courses = await tx<CourseRow[]>`
        select c.course_id, c.code, e.edition_id, e.label, e.title, e.archived_at,
               coalesce((select string_agg(r.email, ', ' order by r.email) from enrollment r where r.edition_id = e.edition_id and r.role = 'owner'), '') as owners,
               (select count(*) from enrollment r where r.edition_id = e.edition_id and r.role = 'student')::int as students
          from course c left join course_edition e on e.course_id = c.course_id
         order by c.code, e.archived_at nulls first, e.label desc`;
            const audit = await tx<{ at: Date; actor: string | null; action: string; subject: unknown }[]>`
        select at, actor, action, subject from audit_log order by at desc limit 50`;
            return { staff, courses, invites, audit: audit.map(a => ({ at: a.at, actor: a.actor, action: a.action, subject: JSON.stringify(a.subject) })) };
        }),
    );
};

/** The admin page's forms. */
export const actions: Actions = {
    /** Gives the account with address `email` the platform role `role`
     *  (`user`, `teacher` or `admin`; anything else is a 400) through
     *  `app.set_platform_role_by_email`, which checks that the caller is an
     *  admin and audits. Answers `{ ok: true }`, or a `fail` with the
     *  database's status and sentence for a refusal (a 403 for a caller who
     *  is not an admin, a 404 for an address no account has logged in with
     *  yet), or a 500 with a fixed sentence for anything else, reported and
     *  not shown (`refusalOf`). */
    setRole: async event => {
        const claims = requireClaims(event);
        const form = await event.request.formData();
        const email = text(form, 'email');
        const role = text(form, 'role');
        if (!['user', 'teacher', 'admin'].includes(role)) return fail(400, { error: 'Unknown role.' });
        try {
            await withContext(ctx => asUser(ctx.sql, claims, tx => tx`select app.set_platform_role_by_email(${email}, ${role}::app.platform_role)`));
        } catch (e) {
            const { status, message } = refusalOf('admin', e);
            return fail(status, { error: message });
        }
        return { ok: true };
    },

    /** Creates an invite labelled `label` through `app.create_teacher_invite`, which refuses anyone but an admin. Answers
     *  `{ invite: { label, link } }`, where `link` carries the secret, shown this once and stored nowhere, and works for everyone who opens it
     *  until the invite is removed; or a `fail` as `setRole` does. */
    createInvite: async event => {
        const claims = requireClaims(event);
        const label = text(await event.request.formData(), 'label');
        try {
            const [row] = await withContext(ctx => asUser(ctx.sql, claims, tx => tx<{ secret: string }[]>`select app.create_teacher_invite(${label}) as secret`));
            if (row === undefined) throw new Error('app.create_teacher_invite returned no row');
            return { invite: { label, link: inviteLink(event.url.origin, row.secret) } };
        } catch (e) {
            const { status, message } = refusalOf('admin', e);
            return fail(status, { error: message });
        }
    },

    /** Removes the invite `invite_id` through `app.revoke_teacher_invite`, which refuses anyone but an admin, so that its link stops working;
     *  the teachers it made stay teachers. Answers `{ ok: true }`; a 400 when `invite_id` is missing or not a uuid; or a `fail` as `setRole`
     *  does, a 404 for an invite already removed. */
    revokeInvite: async event => {
        const claims = requireClaims(event);
        const invite = uuidIn<InviteId>(await event.request.formData(), 'invite_id');
        if (invite === null) return fail(400, { error: 'No invite was named.' });
        try {
            await withContext(ctx => asUser(ctx.sql, claims, tx => tx`select app.revoke_teacher_invite(${invite})`));
        } catch (e) {
            const { status, message } = refusalOf('admin', e);
            return fail(status, { error: message });
        }
        return { ok: true };
    },
};
