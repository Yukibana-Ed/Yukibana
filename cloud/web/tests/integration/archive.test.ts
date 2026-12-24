import { test, expect, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { asUser, connect } from '../../src/lib/server/db.js';
import { s3Bucket } from '../../src/lib/server/storage.js';
import { publishRelease } from '../../src/lib/server/releases.js';
import { archiveProject, deleteProject, purgeArchived } from '../../src/lib/server/projects.js';
import { trustId, trustKey, type ProjectId } from '../../src/lib/ids.js';
import type { Context } from '../../src/lib/server/context.js';
import { ASSISTANT, TEACHER, claimsOf, config } from './env.js';

const sql = await connect(config.databaseUrl);
const bucket = s3Bucket(config.s3);
const ctx: Context = { config, sql, bucket, collector: null };
afterAll(() => sql.end({ timeout: 5 }));

const archive = new Uint8Array(readFileSync(createRequire(import.meta.url).resolve('@yukibana/fixtures/repo.tar.gz')));

/** A new project in the seeded edition (the one `warmup` is in), with one release. */
async function released(slug: string): Promise<ProjectId> {
    const project = await asUser(sql, claimsOf(TEACHER), async tx => {
        const [row] = await tx<{ project_id: string }[]>`
        insert into project (edition_id, slug, title, kind)
        select edition_id, ${slug}, ${slug}, 'rust-cargo' from project where slug = 'warmup'
        returning project_id`;
        if (row === undefined) throw new Error('no seeded project');
        return trustId<ProjectId>(row.project_id);
    });
    await publishRelease(ctx, { kind: 'user', claims: claimsOf(TEACHER) }, project, archive, archive, 'v1', null, null);
    return project;
}

const keysOf = (project: ProjectId) =>
    asUser(sql, claimsOf(TEACHER), async tx =>
        (await tx<{ starter_key: string; teacher_key: string }[]>`select starter_key, teacher_key from project_release where project_id = ${project}`).flatMap(r => [
            trustKey(r.starter_key),
            trustKey(r.teacher_key),
        ]),
    );

test('an owner deletes an archived project for good, and its archives leave the bucket with it', async () => {
    const project = await released(`gone-${Date.now()}`);
    const keys = await keysOf(project);
    expect(keys).toHaveLength(2);
    await expect(deleteProject(ctx, claimsOf(TEACHER), project)).rejects.toMatchObject({ code: '23514' });
    await archiveProject(sql, claimsOf(ASSISTANT), project, true);
    await expect(deleteProject(ctx, claimsOf(ASSISTANT), project)).rejects.toMatchObject({ code: '42501' });
    for (const key of keys) expect(await bucket.head(key)).not.toBeNull();
    expect(await deleteProject(ctx, claimsOf(TEACHER), project)).toEqual({ objects: 2, orphaned: 0 });
    for (const key of keys) expect(await bucket.head(key)).toBeNull();
    expect(await asUser(sql, claimsOf(TEACHER), tx => tx`select 1 from project where project_id = ${project}`)).toHaveLength(0);
});

test('the daily purge leaves a project archived today where it is', async () => {
    const project = await released(`kept-${Date.now()}`);
    await archiveProject(sql, claimsOf(TEACHER), project, true);
    await purgeArchived(ctx);
    expect(await asUser(sql, claimsOf(TEACHER), tx => tx`select 1 from project where project_id = ${project}`)).toHaveLength(1);
    for (const key of await keysOf(project)) expect(await bucket.head(key)).not.toBeNull();
});
