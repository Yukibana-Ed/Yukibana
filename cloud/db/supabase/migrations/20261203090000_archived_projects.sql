-- Archiving projects, and deleting them for good.
--
-- A project that is no longer wanted is archived first: it leaves the edition's list, its students no longer see it,
-- download it, submit to it or read their own submissions to it, and its staff find it under Archived, where it can be restored as it was. Thirty days
-- after it was archived it is deleted for good, with everything in it: releases, tokens, its repository link, and the
-- submissions. An owner can delete it for good sooner, from Archived.
--
-- Submissions were evidence that outlived their project (20260918090400: a project with submissions could not be
-- deleted at all). Automatic deletion thirty days after archiving was asked for (2026-12), and it holds for every
-- project only if an archived project goes whole; the page says how many submissions go with it before an owner
-- deletes it by hand.
--
-- Deleting is a function and nothing else. The bucket holds the archives and the submissions by key, and only the
-- rows know the keys: a `delete` on the table would leave the objects behind with nothing pointing at them. So the
-- table's delete policy and grant go, and `app.delete_project` and `app.purge_archived_projects` return the keys of
-- everything they deleted, for the Worker to remove from the bucket.
--
-- What archiving leaves alone. A linked repository or a token can still publish to an archived project, so that
-- one restored is as current as its repository; a duplicate of the edition leaves archived projects out. The GitHub
-- repository itself is never touched, archived or deleted: deleting the project only drops the link.

set local lock_timeout = '10s';
set local statement_timeout = '5min';

-- When the project was archived; null while it is not. Null is a state here, not a missing value, as for
-- `course_edition.archived_at`: "not archived" has no time to put in its place, and a flag beside a time would be two
-- columns that can disagree. Only `app.archive_project` writes it (it is not in the update grant).
alter table public.project add column archived_at timestamptz;

-- What the purge asks every day: the few archived projects, oldest first. Partial, so live projects cost it nothing.
create index project_archived on public.project (archived_at) where archived_at is not null;

-- How long an archived project is kept before it is deleted for good. One place, so that the pages ("deleted on")
-- and the purge cannot disagree.
create or replace function app.archive_retention()
returns interval
language sql
immutable
set search_path = ''
as $$
  select interval '30 days'
$$;
revoke execute on function app.archive_retention() from public, anon;
grant execute on function app.archive_retention() to authenticated;

-- Returns whether the caller, as a student, may see a project now: enrolled as a student, not archived, and its
-- window open. Replaces the three-argument version, which knew nothing of archiving.
create or replace function app.project_open(edition uuid, available_after timestamptz, closes_at timestamptz, archived_at timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select archived_at is null and app.role_in(edition) = 'student' and app.window_open(available_after, closes_at)
$$;

drop policy project_read on public.project;
create policy project_read on public.project for select to authenticated using (
  app.is_staff(edition_id) or app.project_open(edition_id, available_after, closes_at, archived_at)
);

-- As in 20261007120000, under the new predicate.
create or replace function app.can_submit(project uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.project p
    where p.project_id = project
      and app.project_open(p.edition_id, p.available_after, p.closes_at, p.archived_at)
  )
$$;

-- As in 20261007120000, under the new predicate.
create or replace function app.current_starter(project uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select r.starter_key
  from public.project p
  join public.project_release r on r.project_id = p.project_id
  where p.project_id = project
    and (app.is_staff(p.edition_id) or app.project_open(p.edition_id, p.available_after, p.closes_at, p.archived_at))
  order by r.seq desc
  limit 1
$$;

-- As in 20261106090000, under the new predicate.
create or replace function app.current_release(project uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select r.release_id
  from public.project p
  join public.project_release r on r.project_id = p.project_id
  where p.project_id = current_release.project
    and (app.is_staff(p.edition_id) or app.project_open(p.edition_id, p.available_after, p.closes_at, p.archived_at))
  order by r.seq desc
  limit 1
$$;

-- As in 20261106090000, under the new predicate.
create or replace function app.release_starter(release uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select r.starter_key
  from public.project_release r
  join public.project p on p.project_id = r.project_id
  where r.release_id = release_starter.release
    and (app.is_staff(p.edition_id) or app.project_open(p.edition_id, p.available_after, p.closes_at, p.archived_at))
$$;

-- Returns whether `project` is archived; false for one that does not exist. Security definer, so that a policy on
-- `submission` can ask it of a project the student can no longer read.
create or replace function app.project_archived(project uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.project p where p.project_id = project_archived.project and p.archived_at is not null)
$$;
revoke execute on function app.project_archived(uuid) from public, anon;
grant execute on function app.project_archived(uuid) to authenticated;

-- An archived project never shows to its students, not even through their own submissions to it (Ambrus, 2026-12):
-- until now a student read their own submissions to a project whatever became of it, which is right for a closed
-- window and wrong for an archived project. Staff read them all, as before.
drop policy submission_read on public.submission;
create policy submission_read on public.submission for select to authenticated using (
  (author_id = (select auth.uid()) and not app.project_archived(project_id)) or app.is_staff(edition_id)
);

-- As in 20261007120000, under the new predicate, and a student's own submission no longer tells them the deadline of
-- an archived project (see submission_read above).
create or replace function app.deadline_of(project uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select p.deadline
  from public.project p
  where p.project_id = project
    and (
      app.is_staff(p.edition_id)
      or app.project_open(p.edition_id, p.available_after, p.closes_at, p.archived_at)
      or (p.archived_at is null
          and exists (select 1 from public.submission s where s.project_id = p.project_id and s.author_id = (select auth.uid())))
    )
$$;

-- As in 20261021150000, with an archived project refused as one that is not open, with no date: to a student it is
-- the same as a draft, gone from their list with nothing to wait for.
create or replace function app.submit_refusal(project uuid)
returns table (
  reason text,
  role app.edition_role,
  course_title text,
  edition_label text,
  at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.reason, r.role, r.course_title, r.edition_label,
         case r.reason when 'not_open' then r.available_after when 'closed' then r.closes_at end
  from (
    select
      case
        when m.role <> 'student' then 'staff'
        when p.archived_at is not null then 'not_open'
        when app.window_open(p.available_after, p.closes_at) then null
        when p.closes_at is not null and p.closes_at <= now() then 'closed'
        else 'not_open'
      end as reason,
      m.role, e.title as course_title, e.label as edition_label,
      case when p.archived_at is null then p.available_after end as available_after, p.closes_at
    from public.project p
    join public.course_edition e on e.edition_id = p.edition_id
    cross join lateral (select app.role_in(p.edition_id) as role) m
    where p.project_id = submit_refusal.project
      and m.role is not null
  ) r
  where r.reason is not null
$$;

-- Nothing calls the three-argument version any more; left in place it would be a second answer to "may this student
-- see it?" that ignores archiving. Every caller was replaced above.
-- squawk-ignore ban-drop-function
drop function app.project_open(uuid, timestamptz, timestamptz);

-- As in 20261021090000, leaving archived projects behind: a duplicate is "this again", and what was archived was not
-- wanted again.
create or replace function app.duplicate_edition(from_edition uuid, new_label text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  eid uuid;
begin
  if not app.is_owner(from_edition) then
    raise exception 'only an owner may duplicate an edition' using errcode = '42501';
  end if;
  insert into public.course_edition (course_id, label, title)
  select e.course_id, new_label, e.title from public.course_edition e where e.edition_id = from_edition
  returning edition_id into eid;

  insert into public.enrollment (edition_id, email, role, source, user_id)
  select eid, e.email, e.role, e.source, e.user_id
  from public.enrollment e
  where e.edition_id = from_edition and e.role in ('assistant', 'owner');

  -- Projects come along without their releases: this year's starter is a
  -- new upload, and last year's teacher archive stays with last year.
  insert into public.project (edition_id, slug, title, kind, position, created_by)
  select eid, slug, title, kind, position, (select auth.uid())
  from public.project
  where edition_id = from_edition and archived_at is null;

  perform app.audit('duplicate_edition', jsonb_build_object('source', from_edition, 'edition_id', eid, 'label', new_label));
  return eid;
end
$$;

-- Archives `project` when `archived` is true, keeping the time it was first archived if it already is (so asking
-- twice does not restart the thirty days), and restores it otherwise, as it was before.
--
-- Requires: the caller may edit the project's edition's projects (`app.may_edit_projects`: staff, admins), else
-- 42501, the same refusal for a project that does not exist.
create or replace function app.archive_project(project uuid, archived boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.project p
  set archived_at = case when archive_project.archived then coalesce(p.archived_at, now()) end
  where p.project_id = archive_project.project and app.may_edit_projects(p.edition_id);
  if not found then
    raise exception 'Only staff of this edition can archive or restore its projects.' using errcode = '42501';
  end if;
  perform app.audit('archive_project', jsonb_build_object('project_id', archive_project.project, 'archived', archive_project.archived));
end
$$;
revoke execute on function app.archive_project(uuid, boolean) from public, anon;
grant execute on function app.archive_project(uuid, boolean) to authenticated;

-- Deletes `project` and everything in it, and returns the bucket key of every object its rows named: each release's
-- starter and teacher archive, and each submission. The rows are gone when this returns; the objects are the caller's
-- to remove. Writes the audit row, with `actor` as given (null for the purge).
--
-- Requires: `project` exists. Nobody calls it but the two functions below, which decide who may.
create or replace function app.remove_project(project uuid, actor uuid)
returns setof text
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.project%rowtype;
  keys text[];
  submissions bigint;
begin
  select * into p from public.project where project_id = remove_project.project for update;
  select coalesce(array_agg(k), '{}') into keys from (
    select unnest(array[r.starter_key, r.teacher_key]) as k from public.project_release r where r.project_id = p.project_id
    union all
    select s.object_key from public.submission s where s.project_id = p.project_id
  ) o;
  -- Submissions first: they restrict deleting the project and its releases (20260918090400, 20261021130000).
  delete from public.submission s where s.project_id = p.project_id;
  get diagnostics submissions = row_count;
  -- Releases, tokens and the repository link go with it (on delete cascade).
  delete from public.project where project_id = p.project_id;
  insert into public.audit_log (actor, action, subject)
  values (remove_project.actor, 'delete_project', jsonb_build_object(
    'project_id', p.project_id, 'edition_id', p.edition_id, 'slug', p.slug, 'title', p.title,
    'archived_at', p.archived_at, 'submissions', submissions, 'objects', cardinality(keys)));
  return query select unnest(keys);
end
$$;
revoke execute on function app.remove_project(uuid, uuid) from public, anon, authenticated;

-- An owner deletes `project` for good, before its thirty days are up. Returns the keys of the objects to remove from
-- the bucket (`app.remove_project`).
--
-- Requires: the caller owns the project's edition (`app.is_owner`, admins included), else 42501, the same for a
-- project that does not exist; and the project is archived, else 23514. Deleting is only ever the second step, from
-- Archived, so nothing is deleted by a mistaken press on a live project.
create or replace function app.delete_project(project uuid)
returns setof text
language plpgsql
security definer
set search_path = ''
as $$
declare
  archived timestamptz;
begin
  select p.archived_at into archived from public.project p
  where p.project_id = delete_project.project and app.is_owner(p.edition_id);
  if not found then
    raise exception 'Only an owner of this edition can delete its projects.' using errcode = '42501';
  end if;
  if archived is null then
    raise exception 'Archive the project first; only an archived project can be deleted.' using errcode = '23514';
  end if;
  return query select app.remove_project(delete_project.project, (select auth.uid()));
end
$$;
revoke execute on function app.delete_project(uuid) from public, anon;
grant execute on function app.delete_project(uuid) to authenticated;

-- Deletes every project archived longer than `app.archive_retention()` ago, and returns the keys of the objects to
-- remove from the bucket. The Worker calls it every day, as the publisher (the role of requests that carry no
-- person): it is idempotent, takes no argument, and does only what is due, so whoever triggers it early changes
-- nothing that would not have changed anyway.
create or replace function app.purge_archived_projects()
returns setof text
language plpgsql
security definer
set search_path = ''
as $$
declare
  due uuid;
begin
  for due in
    select p.project_id from public.project p
    where p.archived_at is not null and p.archived_at <= now() - app.archive_retention()
    order by p.archived_at
  loop
    return query select app.remove_project(due, null);
  end loop;
end
$$;
revoke execute on function app.purge_archived_projects() from public, anon, authenticated;
grant execute on function app.purge_archived_projects() to yukibana_publisher;

-- A delete on the table would leave the project's objects in the bucket with nothing naming them: the functions
-- above are the only way.
drop policy project_delete on public.project;
revoke delete on public.project from authenticated;
