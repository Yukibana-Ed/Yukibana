/** A student's projects and where they stand with each: what the to-do list
 *  and a course's project list are made of.
 *
 *  Read as the student, so the policies decide which projects there are:
 *  only those of editions they are a student in, and only while each
 *  project's window is open, or, for an exam, while it runs for them. Nothing is filtered here beyond the role.
 */

import type { Claims } from '#lib/claims.ts';
import type { StudentProjectRow } from '#lib/progress.ts';
import type { EditionId } from '#lib/ids.ts';
import type { Tx } from './db.ts';

export type { StudentProjectRow };

/** The caller's projects as a student, in their editions' own order: course,
 *  edition, then the order the teacher arranged. `edition` narrows to one. */
export async function studentProjects(tx: Tx, claims: Claims, edition: EditionId | null): Promise<StudentProjectRow[]> {
    return tx<StudentProjectRow[]>`
    select p.project_id, p.edition_id, c.code as course_code, e.title as course_title, e.label as edition_label,
           p.slug, p.title, p.kind::text as kind,
           -- In an exam, the student's own deadline and close (their start shift and extra time included).
           coalesce(w.deadline, p.deadline) as deadline, coalesce(w.closes_at, p.closes_at) as closes_at,
           app.has_exam(p.project_id) as exam,
           app.can_submit(p.project_id) as can_submit,
           app.current_starter(p.project_id) is not null as starter_ready,
           (select count(*)::int from submission s where s.project_id = p.project_id and s.author_id = ${claims.sub}) as submissions,
           (select max(s.submitted_at) from submission s where s.project_id = p.project_id and s.author_id = ${claims.sub}) as last_submitted_at,
           (select s.trigger::text from submission s where s.project_id = p.project_id and s.author_id = ${claims.sub}
             order by s.submitted_at desc, s.submission_id desc limit 1) as last_trigger
    from project p
    join course_edition e on e.edition_id = p.edition_id
    join course c on c.course_id = e.course_id
    left join lateral app.exam_window_for(p.project_id, ${claims.sub}) w on true
    where app.role_in(p.edition_id) = 'student'
      and (${edition}::uuid is null or p.edition_id = ${edition}::uuid)
    order by e.archived_at nulls first, c.code, e.label desc, p.position nulls last, p.created_at`;
}
