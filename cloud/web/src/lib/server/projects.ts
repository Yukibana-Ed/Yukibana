/** Making a project, from the New project page. */

import type { Claims } from '#lib/claims.ts';
import { trustId, type EditionId, type ProjectId } from '#lib/ids.ts';
import type { Kind } from '#lib/kinds.ts';
import { asUser, type Sql } from './db';
import type { Repository } from './github';
import { recordLink } from './github-link';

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
 *  no project either. Throws the database's refusal: 23505 for a slug the
 *  edition has, 42501 for a person who may not. */
export async function createProject(sql: Sql, claims: Claims, edition: EditionId, project: NewProject, repository: Repository | null): Promise<ProjectId> {
    return asUser(sql, claims, async tx => {
        const [row] = await tx<{ project_id: string }[]>`
        insert into project (edition_id, slug, title, kind) values (${edition}, ${project.slug}, ${project.title}, ${project.kind}::app.project_kind)
        returning project_id`;
        if (row === undefined) throw new Error('insert returned nothing');
        const id = trustId<ProjectId>(row.project_id);
        if (repository !== null) await recordLink(tx, id, repository);
        return id;
    });
}
