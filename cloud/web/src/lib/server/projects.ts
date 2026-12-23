/** Making a project, from the New project page; archiving, restoring and deleting one, and the daily purge of the
 *  ones archived long enough ago (20261203090000_archived_projects.sql). */

import type { Claims } from '#lib/claims.ts';
import { trustId, trustKey, type EditionId, type ObjectKey, type ProjectId } from '#lib/ids.ts';
import type { Kind } from '#lib/kinds.ts';
import { report } from '#lib/report.ts';
import type { Context } from './context';
import { asPublisher, asUser, type Sql } from './db';
import type { Bucket } from './storage';
import type { Repository } from './github';
import { recordLink } from './github-link';
import { createExamIn, type ExamInput } from './exams';

/** What a new project is. */
export interface NewProject {
    /** Lowercase letters, digits and dashes, starting with a letter or
     *  digit, at most 64: the folder students unpack. The caller checks it;
     *  the database's constraint checks it again. */
    readonly slug: string;
    /** Not empty. */
    readonly title: string;
    readonly kind: Kind;
}

/** Makes `project` in `edition` as `claims`, under the project policy,
 *  which takes it only from those who may edit the edition's projects, and
 *  returns its id. With `repository` (one `provenRepository` returned, for
 *  this person), links it in the same transaction through `recordLink`, so
 *  a link the database refuses (anybody but an owner on the roster) makes
 *  no project either. With `exam` (New project's "This is an exam"), makes
 *  it an exam in the same transaction too (`app.create_exam`, whose dates
 *  become the project's window), so an exam the database refuses makes no
 *  project. Throws the database's refusal: 23505 for a slug the edition
 *  has, 42501 for a person who may not, 23514 for exam dates out of order. */
export async function createProject(
    sql: Sql,
    claims: Claims,
    edition: EditionId,
    project: NewProject,
    repository: Repository | null,
    exam: ExamInput | null = null,
): Promise<ProjectId> {
    return asUser(sql, claims, async tx => {
        const [row] = await tx<{ project_id: string }[]>`
        insert into project (edition_id, slug, title, kind) values (${edition}, ${project.slug}, ${project.title}, ${project.kind}::app.project_kind)
        returning project_id`;
        if (row === undefined) throw new Error('insert returned nothing');
        const id = trustId<ProjectId>(row.project_id);
        if (repository !== null) await recordLink(tx, id, repository);
        if (exam !== null) await createExamIn(tx, id, exam);
        return id;
    });
}

/** Archives `project` as `claims` when `archived`, and restores it otherwise, through `app.archive_project`. Archiving
 *  an archived project keeps when it was first archived. Throws the database's refusal: 42501 for anybody who may not
 *  edit the edition's projects, and for a project that does not exist. */
export async function archiveProject(sql: Sql, claims: Claims, project: ProjectId, archived: boolean): Promise<void> {
    await asUser(sql, claims, tx => tx`select app.archive_project(${project}, ${archived})`);
}

/** What deleting removed. */
export interface Deleted {
    /** How many objects the deleted rows named: releases' archives and submissions. */
    readonly objects: number;
    /** Those of them the bucket did not remove; each is reported as orphaned. Zero when all went. */
    readonly orphaned: number;
}

/** Removes `keys` from `bucket`, one after another, and says how many of them it could not; each failure is reported
 *  under `where` as an orphan, an object no row names any more. Never throws. */
async function removeObjects(bucket: Bucket, keys: readonly ObjectKey[], where: string): Promise<Deleted> {
    let orphaned = 0;
    for (const key of keys) {
        try {
            await bucket.delete(key);
        } catch (e) {
            orphaned += 1;
            report(where, `orphaned ${key}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    return { objects: keys.length, orphaned };
}

/** Deletes the archived `project` for good as `claims`, through `app.delete_project`, and then its objects from the
 *  bucket. The rows are gone once the transaction commits, so an object the bucket refuses to remove is reported and
 *  counted, not retried: nothing names it any more. Throws the database's refusal, with nothing deleted: 42501 for
 *  anybody but an owner of its edition (admins included) and for a project that does not exist, 23514 for a project
 *  that is not archived. */
export async function deleteProject(ctx: Context, claims: Claims, project: ProjectId): Promise<Deleted> {
    const keys = await asUser(ctx.sql, claims, async tx => (await tx<{ key: string }[]>`select k as key from app.delete_project(${project}) k`).map(r => trustKey(r.key)));
    return removeObjects(ctx.bucket, keys, 'projects');
}

/** Deletes every project archived longer than the retention ago (`app.archive_retention()`, thirty days), with its
 *  objects, as the publisher; what the Worker's daily schedule runs. Idempotent and harmless to run early: it deletes
 *  only what is due. Throws only when the database does; bucket failures are reported orphans, as in `deleteProject`. */
export async function purgeArchived(ctx: Context): Promise<Deleted> {
    const keys = await asPublisher(ctx.sql, async tx => (await tx<{ key: string }[]>`select k as key from app.purge_archived_projects() k`).map(r => trustKey(r.key)));
    return removeObjects(ctx.bucket, keys, 'purge');
}
