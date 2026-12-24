-- Proctoring: an exam with telemetry gets an exam session on the collector (the telemetry server) when it is marked
-- ready, and the collector is kept in step with every later change (docs/exams/design.md, "Flows"; docs/exams/plan.md,
-- R4). The Worker makes the calls, since the database cannot; it asks the functions below, as the member of staff who
-- made the change, to store what the collector answered.
--
-- The exams migration (20261217090000) added the collector's columns, `session_ref`, `websocket_url` and
-- `dashboard_url`, written by nothing until now. This adds the revision the collector last accepted, so the Exam tab
-- can say that proctoring is out of date when a call failed; the writes that store the session and that revision; the
-- staff-only read the dashboard's launch needs; the session in a participant's settings, so the Worker can sign their
-- token; and a title change that counts as a change to the exam, since the title is in every participant's settings
-- and in the collector's session.
--
-- A student never reads `session_ref` or `dashboard_url` from `exam` (its policy is staff only, as before). The one way
-- a participant learns an exam session's id is their own settings, for the exam they sit, which is what their token
-- names anyway.

set local lock_timeout = '10s';
set local statement_timeout = '5min';

-- The exam's `revision` the collector last accepted: the roster, times and title it holds are those of that revision.
-- Null until it accepted any. Behind `revision` while a change has not reached it (the Worker's call failed, or is on
-- its way): the Exam tab then offers to send it again. A revision is a count of changes, not all of which concern the
-- collector (closing does too), so equal means "nothing to send", and behind means "maybe something to send".
alter table public.exam add column collector_revision bigint;

-- Stores the exam session the collector made for the exam of `project`: its id (`session_ref`, the `aud` of every
-- token for it), its student endpoint and its dashboard, and the exam's `revision` the session was made from. The
-- collector's `POST` is idempotent on the project's id, so a retry answers the same session, and storing it again
-- changes nothing but the revision.
--
-- Requires: may manage, else 42501; the exam ready, with telemetry and not closed, else 23514 (a session is made only
-- for an exam about to be sat); a session id, else 22023; no other session stored already, else 23514 (a second one
-- would leave the first's students and dashboard pointing at a session nobody reads); `revision` not ahead of the
-- exam's, else 22023.
create or replace function app.set_exam_session(project uuid, session_ref text, websocket_url text, dashboard_url text, revision bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  x public.exam;
begin
  perform app.lock_exam_project(set_exam_session.project);
  select * into x from public.exam e where e.project_id = set_exam_session.project;
  if x.ready_at is null or not x.telemetry or x.closed_at is not null then
    raise exception 'Only a ready exam with telemetry, not closed, gets an exam session.' using errcode = '23514';
  end if;
  if coalesce(set_exam_session.session_ref, '') = '' or coalesce(set_exam_session.websocket_url, '') = '' or coalesce(set_exam_session.dashboard_url, '') = '' then
    raise exception 'An exam session needs its id and both its addresses.' using errcode = '22023';
  end if;
  if x.session_ref is not null and x.session_ref <> set_exam_session.session_ref then
    raise exception 'This exam already has another exam session.' using errcode = '23514';
  end if;
  if set_exam_session.revision is null or set_exam_session.revision > x.revision then
    raise exception 'That revision of the exam does not exist yet.' using errcode = '22023';
  end if;
  update public.exam e
  set session_ref = set_exam_session.session_ref, websocket_url = set_exam_session.websocket_url,
      dashboard_url = set_exam_session.dashboard_url,
      collector_revision = greatest(e.collector_revision, set_exam_session.revision)
  where e.project_id = x.project_id;
  perform app.audit('set_exam_session', jsonb_build_object('project_id', x.project_id, 'session_ref', set_exam_session.session_ref,
                                                           'revision', set_exam_session.revision));
end
$$;
revoke execute on function app.set_exam_session(uuid, text, text, text, bigint) from public, anon;
grant execute on function app.set_exam_session(uuid, text, text, text, bigint) to authenticated;

-- Records that the collector accepted the exam of `project` as it was at `revision`. Never moves backwards: of two
-- calls that cross, the later revision stays. Recording a revision already recorded writes nothing.
--
-- Requires: may manage, else 42501; an exam session stored, else 23514; `revision` not ahead of the exam's, else 22023.
create or replace function app.record_exam_sync(project uuid, revision bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  x public.exam;
begin
  perform app.lock_exam_project(record_exam_sync.project);
  select * into x from public.exam e where e.project_id = record_exam_sync.project;
  if x.session_ref is null then
    raise exception 'This exam has no exam session to keep in step.' using errcode = '23514';
  end if;
  if record_exam_sync.revision is null or record_exam_sync.revision > x.revision then
    raise exception 'That revision of the exam does not exist yet.' using errcode = '22023';
  end if;
  if x.collector_revision is not null and x.collector_revision >= record_exam_sync.revision then
    return;
  end if;
  update public.exam e set collector_revision = record_exam_sync.revision where e.project_id = x.project_id;
  perform app.audit('sync_exam_session', jsonb_build_object('project_id', x.project_id, 'revision', record_exam_sync.revision));
end
$$;
revoke execute on function app.record_exam_sync(uuid, bigint) from public, anon;
grant execute on function app.record_exam_sync(uuid, bigint) to authenticated;

-- What "Open dashboard" needs to sign a launch token for the caller (design, contract 3): the exam session, its
-- dashboard, and who the caller is (their id and the name the dashboard shows: their full name, else their GitHub
-- login, else their address). Who counts as staff is decided here, at each launch; the collector keeps no list. Each
-- launch is audited: it lets somebody watch students work.
--
-- Requires: may manage, else 42501 (the same for a project that does not exist or has no exam); an exam session, else
-- 23514.
create or replace function app.open_exam_dashboard(project uuid)
returns table (session_ref text, dashboard_url text, user_id uuid, name text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  x public.exam;
begin
  perform app.lock_exam_project(open_exam_dashboard.project);
  select * into x from public.exam e where e.project_id = open_exam_dashboard.project;
  if x.session_ref is null or x.dashboard_url is null then
    raise exception 'This exam has no exam session yet, so no dashboard.' using errcode = '23514';
  end if;
  perform app.audit('open_exam_dashboard', jsonb_build_object('project_id', x.project_id, 'session_ref', x.session_ref));
  return query
    select x.session_ref, x.dashboard_url, u.id,
           coalesce(nullif(a.full_name, ''), a.github_login, u.email::text, u.id::text)
    from auth.users u
    left join public.app_user a on a.user_id = u.id
    where u.id = (select auth.uid());
end
$$;
revoke execute on function app.open_exam_dashboard(uuid) from public, anon;
grant execute on function app.open_exam_dashboard(uuid) to authenticated;

-- As in 20261217090000, with the exam session's id (`session_ref`) beside its student endpoint, both only for an exam
-- with telemetry that is ready: the Worker signs the participant's token for that session, and it is the session of
-- the exam the caller sits, never another (the row is theirs, as before). Dropped and created because a function's
-- columns cannot be added with `create or replace`; the Worker names the columns it reads, so one deployed before this
-- keeps working.
-- squawk-ignore ban-drop-function
drop function app.exam_settings_for(uuid);
create function app.exam_settings_for(project uuid)
returns table (
  project_id uuid, title text, revision bigint, server_time timestamptz, refresh_after_sec integer,
  start timestamptz, deadline timestamptz, closes_at timestamptz,
  telemetry boolean, websocket_url text, ready boolean, session_ref text
)
language sql
stable
security definer
set search_path = ''
as $$
  select e.project_id, p.title, ep.revision, now(), 60,
         w.start,
         case when e.closed_at is null then w.deadline else least(w.deadline, e.closed_at) end,
         case when e.closed_at is null then w.closes_at else least(w.closes_at, e.closed_at) end,
         e.telemetry,
         case when e.telemetry and e.ready_at is not null then e.websocket_url end,
         e.ready_at is not null,
         case when e.telemetry and e.ready_at is not null then e.session_ref end
  from public.exam e
  join public.exam_participant ep on ep.project_id = e.project_id and ep.user_id = (select auth.uid())
  join public.project p on p.project_id = e.project_id
  cross join lateral app.exam_window_for(e.project_id, ep.user_id) w
  where e.project_id = exam_settings_for.project
    and app.role_in(e.edition_id) = 'student'
    and p.archived_at is null
    and now() >= w.start - app.exam_notice()
$$;
revoke execute on function app.exam_settings_for(uuid) from public, anon;
grant execute on function app.exam_settings_for(uuid) to authenticated;

-- As in 20261217090000, and the title. An exam's title is its project's, in every participant's settings and in the
-- collector's session, so renaming the project is a change to the exam: every participant's revision moves, so their
-- IDE shows the new title, and the exam's, so the collector is told. Unlike the dates, the title may change after the
-- exam is closed (the collector accepts a title after its end, too). A project without an exam is not touched.
create or replace function app.guard_exam_dates()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  x public.exam;
  rev bigint;
  moved boolean := (new.available_after, new.deadline, new.closes_at) is distinct from (old.available_after, old.deadline, old.closes_at);
  renamed boolean := new.title is distinct from old.title;
begin
  if not moved and not renamed then
    return new;
  end if;
  select * into x from public.exam e where e.project_id = new.project_id for update;
  if not found then
    return new;
  end if;
  if moved then
    if x.closed_at is not null then
      raise exception 'This exam is closed; its dates can no longer change.' using errcode = '23514';
    end if;
    if new.available_after is null or new.deadline is null or new.closes_at is null then
      raise exception 'An exam needs a start, a deadline and a close.' using errcode = '23514';
    end if;
    if not (new.available_after < new.deadline and new.deadline <= new.closes_at) then
      raise exception 'An exam''s deadline comes after its start, and its close not before its deadline.' using errcode = '23514';
    end if;
  end if;
  update public.exam e set revision = e.revision + 1 where e.project_id = new.project_id returning e.revision into rev;
  update public.exam_participant ep set revision = rev where ep.project_id = new.project_id;
  if moved then
    perform app.audit('move_exam', jsonb_build_object('project_id', new.project_id, 'start', new.available_after,
                                                      'deadline', new.deadline, 'closes_at', new.closes_at));
  end if;
  if renamed then
    perform app.audit('rename_exam', jsonb_build_object('project_id', new.project_id, 'title', new.title));
  end if;
  return new;
end
$$;

-- The trigger fires on the title too, now. Dropped and created: a trigger's column list cannot be altered.
drop trigger project_exam_dates on public.project;
create trigger project_exam_dates before update of available_after, deadline, closes_at, title on public.project
  for each row execute function app.guard_exam_dates();
