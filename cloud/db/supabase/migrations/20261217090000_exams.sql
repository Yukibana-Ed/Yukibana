-- Exams: sittings of a project, each with its own dates, participants and settings (docs/exams/design.md, "Registry
-- model"; docs/exams/plan.md, R1).
--
-- An exam is not a kind of project. A project is the assignment; an exam is one sitting of it, so a project can have
-- several (a resit, two sittings of one class) and stay usable as an exercise. A project used only as an exam leaves
-- its own window empty, and its students see it only through the exam.
--
-- Only what a teacher did is stored: `armed_at`, `closed_at`. Whether an exam is upcoming, running or over follows
-- from the time, as lateness already does (20261007120000), so that moving a date moves everything with it.
--
-- What a participant gets while their exam runs, and why it is decided here. The IDE's routes do not change
-- (`/api/projects/:id/starter`, `/api/projects/:id/submissions`): `app.project_open`, `app.can_submit`,
-- `app.current_starter`, `app.deadline_of` and the submission stamp follow the exam. The exam takes precedence over
-- the project's own window while it runs for that student: they download the release pinned when the exam was armed,
-- not the newest (a push during the exam, or next year's exercise, never changes what they get), their deadline is
-- the exam's plus their extra time, and their submissions carry the exam's id. Outside their exam the project's own
-- window decides, as before.
--
-- Which starter a student gets is decided in `app.current_starter` (and its twins `app.current_release` and
-- `app.release_starter`, which must agree with it) from `app.running_exam`, which asks `app.exam_window_for`. The
-- project storage change edits those, not the routes (plan, "Coordination with the project storage change"); the
-- pgTAP file `exams.test.sql` is the contract it keeps green.
--
-- Archiving (decided 2026-12-17): a project cannot be archived while one of its exams is armed and not closed; staff
-- close the exam first. An archived project's exams count for nobody (no listing, no download, no submission) and
-- cannot be armed or created; restoring brings them back as they were, and the purge deletes them with the project.
-- Arming needs a release to pin (decided 2026-12-17): without one it is refused.
--
-- The collector's columns (`session_ref`, `websocket_url`, `dashboard_url`) and the archive's (`archive_key`,
-- `archive_sha256`) are added now and written by nothing yet, so phases 3 and 4 need no migration of their own.

set local lock_timeout = '10s';
set local statement_timeout = '5min';

-- How a submission was made: by the student, or by the IDE at their deadline. A claim the IDE makes, recorded as
-- sent; it decides nothing.
create type app.submission_trigger as enum ('manual', 'auto');

create table public.exam (
  exam_id        uuid primary key default app.uuidv7(),
  -- Both, as in `submission`: the pair references the project, so an exam can only name a project of the edition it
  -- claims, and policies and realtime topics read the edition without a join.
  edition_id     uuid not null,
  project_id     uuid not null,
  title          text not null check (btrim(title) <> ''),
  -- Every participant's times are these plus their own extra time on `deadline` and `closes_at`. All three are
  -- required: an exam always ends (open decision 2), and `closes_at` (default deadline + 5 min) gives a slow upload
  -- room after the deadline.
  start          timestamptz not null,
  deadline       timestamptz not null,
  closes_at      timestamptz not null,
  telemetry      boolean not null default false,
  auto_submit    boolean not null default true,
  -- Seconds before the deadline at which the IDE warns. Empty means no warnings.
  warn_before    bigint[] not null default '{900,300,60}'
    check (0 < all (warn_before) and array_position(warn_before, null) is null),
  -- The release students download, pinned by `app.arm_exam` and never changed after.
  release_id     uuid,
  armed_at       timestamptz,
  closed_at      timestamptz,
  -- Counts every change to the exam or its participants; each participant's `revision` is the value of the last
  -- change that touched them, which is the settings' `revision` (design, contract 1).
  revision       bigint not null default 0,
  -- From the collector, at arming with telemetry (phase 3).
  session_ref    text,
  websocket_url  text,
  dashboard_url  text,
  -- The collector's archive once fetched into the bucket (phase 4). A key, never a URL (cloud/CLAUDE.md).
  archive_key    text unique,
  archive_sha256 bytea check (octet_length(archive_sha256) = 32),
  created_by     uuid not null references public.app_user (user_id) on delete restrict,
  created_at     timestamptz not null default now(),
  constraint exam_deadline_after_start check (deadline > start),
  constraint exam_closes_after_deadline check (closes_at >= deadline),
  -- Armed means pinned, and the other way round.
  constraint exam_armed_pins check ((armed_at is null) = (release_id is null)),
  -- What `submission` references, so a submission can only name an exam of its own project.
  unique (project_id, exam_id),
  -- Cascade: an exam belongs to its project, and goes when the project is deleted (`app.remove_project` deletes the
  -- submissions first, which reference the exam).
  foreign key (edition_id, project_id) references public.project (edition_id, project_id) on delete cascade,
  -- The pinned release is one of the exam's own project. No action rather than restrict: deleting the project
  -- cascades to its releases and its exams in one statement, and only a check at the statement's end sees both gone.
  foreign key (project_id, release_id) references public.project_release (project_id, release_id)
);

-- Who sits an exam. Filled with the edition's students when the exam is created; staff remove some (two sittings of
-- one class) or give extra time. Only people with an account: an enrolment still waiting for its first login has no
-- user id, and staff add that student once they have logged in.
create table public.exam_participant (
  exam_id    uuid not null references public.exam (exam_id) on delete cascade,
  user_id    uuid not null references public.app_user (user_id) on delete cascade,
  -- Added to the deadline and to `closes_at`, never to the start.
  extra_time interval not null default interval '0' check (extra_time >= interval '0'),
  revision   bigint not null default 0,
  primary key (exam_id, user_id)
);
-- What every student request asks: "is an exam of this project running for me?", from the participant's side.
create index exam_participant_by_user on public.exam_participant (user_id, exam_id);

alter table public.exam             enable row level security;
alter table public.exam_participant enable row level security;
revoke all on public.exam, public.exam_participant from public, anon, authenticated;

-- Submissions say which exam they were made in, and how. `exam_id` is stamped by the server (`app.stamp_submission`
-- below), never taken from the client; null outside an exam and for every row made before this migration.
alter table public.submission add column exam_id uuid;
-- As 20261021130000's base release: NOT VALID spares only the rows already there, all null, so there is nothing a
-- validation could find; every row written from now on is checked.
alter table public.submission
  add constraint submission_exam foreign key (project_id, exam_id)
  references public.exam (project_id, exam_id) on delete restrict not valid;
alter table public.submission add column trigger app.submission_trigger not null default 'manual';
-- The exam's Submissions tab lists one exam's rows.
create index submission_by_exam on public.submission (exam_id, author_id, submitted_at desc) where exam_id is not null;

-- Who manages exams: staff of the edition, owners and assistants alike (design, decision 7). Named once, as
-- `app.may_edit_projects` is, so the pages ask it to decide whether to draw the controls.
create or replace function app.may_manage_exams(edition uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select app.is_staff(edition)
$$;
revoke execute on function app.may_manage_exams(uuid) from public, anon;
grant execute on function app.may_manage_exams(uuid) to authenticated;

-- How long before its start a participant sees an upcoming exam listed (open decision 4: the day before, title and
-- times only). One place, so that `app.my_exams` and `app.exam_settings_for` cannot disagree.
create or replace function app.exam_notice()
returns interval
language sql
immutable
set search_path = ''
as $$
  select interval '1 day'
$$;
revoke execute on function app.exam_notice() from public, anon;
grant execute on function app.exam_notice() to authenticated;

-- Staff read every exam of their editions, collector references included. Students read no exam row: theirs reaches
-- them through `app.my_exams` and `app.exam_settings_for`, which leave out the rest.
create policy exam_read on public.exam for select to authenticated using (
  app.is_staff(edition_id)
);

-- Staff read the participants of their editions' exams. A student does not read even their own row: their times
-- come from `app.exam_window_for`, and nobody else's extra time is theirs to know.
create policy exam_participant_read on public.exam_participant for select to authenticated using (
  exists (select 1 from public.exam e where e.exam_id = exam_participant.exam_id and app.is_staff(e.edition_id))
);

grant select on public.exam, public.exam_participant to authenticated;

-- One participant's own times in `exam`: the start, and the deadline and close moved by their extra time. No row when
-- they are not a participant, and none unless the caller is that participant or staff of the exam's edition.
-- Nothing else here knows how extra time applies: every question about a student's exam times asks this.
--
-- Security definer: a student cannot read `exam_participant`, and this is how they read their own times.
create or replace function app.exam_window_for(exam uuid, participant uuid)
returns table (start timestamptz, deadline timestamptz, closes_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select e.start, e.deadline + p.extra_time, e.closes_at + p.extra_time
  from public.exam e
  join public.exam_participant p on p.exam_id = e.exam_id
  where e.exam_id = exam_window_for.exam
    and p.user_id = exam_window_for.participant
    and (p.user_id = (select auth.uid()) or app.is_staff(e.edition_id))
$$;
revoke execute on function app.exam_window_for(uuid, uuid) from public, anon;
grant execute on function app.exam_window_for(uuid, uuid) to authenticated;

-- The exam of `project` running for the caller now, or null. Running means: the caller is a student of the edition
-- and a participant, the exam is armed and not closed, the project is not archived, and now is in the caller's own
-- window, from the start to their `closes_at`. At most one can be: `app.exam_overlaps` refuses a student two exams
-- of one project whose windows meet. The one definition of "running"; everything that lets the exam take precedence
-- asks it.
--
-- Security definer, as `app.exam_window_for`. Executable by `authenticated` because `app.project_open`, which the
-- project policy calls as the caller, asks it; it tells a student only the id of their own running exam.
create or replace function app.running_exam(project uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select e.exam_id
  from public.exam e
  join public.project p on p.project_id = e.project_id
  cross join lateral app.exam_window_for(e.exam_id, (select auth.uid())) w
  where e.project_id = running_exam.project
    and e.armed_at is not null
    and e.closed_at is null
    and p.archived_at is null
    and app.role_in(e.edition_id) = 'student'
    and w.start <= now() and now() < w.closes_at
  order by e.start desc
  limit 1
$$;
revoke execute on function app.running_exam(uuid) from public, anon;
grant execute on function app.running_exam(uuid) to authenticated;

-- Returns whether the caller, as a student, may see `project` now: enrolled as a student, not archived, and either its
-- own window open or an exam of it running for them. Replaces the four-argument version (20261203090000), which could
-- not ask about exams because it was not told which project it was asked about.
create or replace function app.project_open(project uuid, edition uuid, available_after timestamptz, closes_at timestamptz, archived_at timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select archived_at is null
     and app.role_in(edition) = 'student'
     and (app.window_open(available_after, closes_at) or app.running_exam(project) is not null)
$$;
revoke execute on function app.project_open(uuid, uuid, timestamptz, timestamptz, timestamptz) from public, anon;
grant execute on function app.project_open(uuid, uuid, timestamptz, timestamptz, timestamptz) to authenticated;

drop policy project_read on public.project;
create policy project_read on public.project for select to authenticated using (
  app.is_staff(edition_id) or app.project_open(project_id, edition_id, available_after, closes_at, archived_at)
);

-- As in 20261203090000, under the new predicate: open to them by its window, or by their running exam. A participant
-- past their own `closes_at` is no longer running, so they are refused unless the project's own window is open.
create or replace function app.can_submit(project uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.project p
    where p.project_id = can_submit.project
      and app.project_open(p.project_id, p.edition_id, p.available_after, p.closes_at, p.archived_at)
  )
$$;

-- The starter a student may download now. During their exam, the release pinned when it was armed, whatever has been
-- published since; otherwise, as in 20261203090000, the newest release while the project is open to them. Staff
-- always get the newest. The one place that decides which starter a student gets.
create or replace function app.current_starter(project uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when x.exam is not null then (
      select r.starter_key
      from public.exam e
      join public.project_release r on r.release_id = e.release_id
      where e.exam_id = x.exam
    )
    else (
      select r.starter_key
      from public.project p
      join public.project_release r on r.project_id = p.project_id
      where p.project_id = current_starter.project
        and (app.is_staff(p.edition_id) or app.project_open(p.project_id, p.edition_id, p.available_after, p.closes_at, p.archived_at))
      order by r.seq desc
      limit 1
    )
  end
  from (select app.running_exam(current_starter.project) as exam) x
$$;

-- The release whose starter `app.current_starter` hands out, under the same rule: the pinned one during an exam, so
-- the IDE never offers a student the newer release as an update while their exam runs.
create or replace function app.current_release(project uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when x.exam is not null then (select e.release_id from public.exam e where e.exam_id = x.exam)
    else (
      select r.release_id
      from public.project p
      join public.project_release r on r.project_id = p.project_id
      where p.project_id = current_release.project
        and (app.is_staff(p.edition_id) or app.project_open(p.project_id, p.edition_id, p.available_after, p.closes_at, p.archived_at))
      order by r.seq desc
      limit 1
    )
  end
  from (select app.running_exam(current_release.project) as exam) x
$$;

-- The starter of `release`, as in 20261203090000, except that during their exam a student gets the pinned release's
-- starter and no other: the release ids a student holds from an earlier exercise must not open another version
-- during the exam.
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
  cross join lateral (select app.running_exam(p.project_id) as exam) x
  where r.release_id = release_starter.release
    and (
      app.is_staff(p.edition_id)
      or (x.exam is not null and r.release_id = (select e.release_id from public.exam e where e.exam_id = x.exam))
      or (x.exam is null and app.project_open(p.project_id, p.edition_id, p.available_after, p.closes_at, p.archived_at))
    )
$$;

-- The deadline of `project` for the caller: during their exam, their own (the exam's, plus their extra time);
-- otherwise as in 20261203090000. After an exam a submission's lateness is a question about that exam, and staff ask
-- it with `app.exam_window_for(submission.exam_id, submission.author_id)`.
create or replace function app.deadline_of(project uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select w.deadline from app.exam_window_for(app.running_exam(deadline_of.project), (select auth.uid())) w),
    (select p.deadline
     from public.project p
     where p.project_id = deadline_of.project
       and (
         app.is_staff(p.edition_id)
         or app.project_open(p.project_id, p.edition_id, p.available_after, p.closes_at, p.archived_at)
         or (p.archived_at is null
             and exists (select 1 from public.submission s where s.project_id = p.project_id and s.author_id = (select auth.uid())))
       ))
  )
$$;

-- As in 20261203090000, with exams. A student with a running exam is not refused. One who sits, or sat, an exam of
-- the project is told about the exam rather than the project's own window: 'not_open' at their start while it is
-- upcoming or not yet armed, 'closed' at their own close (or when staff closed it) once it is over. An upcoming exam
-- is told before one that is over. The reasons stay the three the Worker knows.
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
  select r.reason, r.role, r.course_title, r.edition_label, r.at
  from (
    select
      case
        when m.role <> 'student' then 'staff'
        when p.archived_at is not null then 'not_open'
        when app.running_exam(p.project_id) is not null then null
        when app.window_open(p.available_after, p.closes_at) then null
        when x.reason is not null then x.reason
        when p.closes_at is not null and p.closes_at <= now() then 'closed'
        else 'not_open'
      end as reason,
      case
        when m.role <> 'student' or p.archived_at is not null then null
        when x.reason is not null then x.at
        when p.closes_at is not null and p.closes_at <= now() then p.closes_at
        else p.available_after
      end as at,
      m.role, e.title as course_title, e.label as edition_label
    from public.project p
    join public.course_edition e on e.edition_id = p.edition_id
    cross join lateral (select app.role_in(p.edition_id) as role) m
    left join lateral (
      select s.reason, s.at
      from (
        select
          case when ex.closed_at is null and now() < w.closes_at then 'not_open' else 'closed' end as reason,
          case when ex.closed_at is null and now() < w.closes_at then w.start else least(w.closes_at, ex.closed_at) end as at
        from public.exam ex
        cross join lateral app.exam_window_for(ex.exam_id, (select auth.uid())) w
        where ex.project_id = p.project_id
      ) s
      order by s.reason desc, case when s.reason = 'not_open' then s.at end asc, s.at desc
      limit 1
    ) x on true
    where p.project_id = submit_refusal.project
      and m.role is not null
  ) r
  where r.reason is not null
$$;

-- Nothing calls the four-argument version any more (every caller was replaced above, and the Worker never called
-- it); left in place it would be a second answer to "may this student see it?" that ignores exams.
-- squawk-ignore ban-drop-function
drop function app.project_open(uuid, timestamptz, timestamptz, timestamptz);

-- As in 20261021130000, and the exam: a submission made while the author's exam runs carries its id, whatever the
-- client sent. The trigger column is the client's to say, 'manual' when it says nothing.
create or replace function app.stamp_submission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.author_id    := (select auth.uid());
  new.submitted_at := now();
  if new.base_release_id is not null and not app.is_release_of(new.project_id, new.base_release_id) then
    new.base_release_id := null;
  end if;
  new.exam_id := app.running_exam(new.project_id);
  new.trigger := coalesce(new.trigger, 'manual');
  return new;
end
$$;
revoke execute on function app.stamp_submission() from public, anon, authenticated;

-- Whether `participant`, in `exam`, would sit two exams of one project at once: their window there meets their
-- window in another exam of the same project that is not closed. Two would make "which exam is running" ambiguous,
-- and a student is in at most one sitting at a time (design, "Registry model"). Asked by every write that adds a
-- participant or moves a window, after the write, with the project row locked so two writes take turns. The windows
-- are `app.exam_window_for`'s, which answers the staff member asking.
create or replace function app.exam_overlaps(exam uuid, participant uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.exam a
    cross join lateral app.exam_window_for(a.exam_id, exam_overlaps.participant) wa
    join public.exam b on b.project_id = a.project_id and b.exam_id <> a.exam_id and b.closed_at is null
    cross join lateral app.exam_window_for(b.exam_id, exam_overlaps.participant) wb
    where a.exam_id = exam_overlaps.exam
      and wa.start < wb.closes_at
      and wb.start < wa.closes_at
  )
$$;
revoke execute on function app.exam_overlaps(uuid, uuid) from public, anon, authenticated;

-- Locks the project of `exam` and returns it, if the caller may manage the edition's exams; raises 42501 otherwise,
-- the same for an exam that does not exist. Every exam write starts here, so concurrent writes to one project's exams
-- (and archiving it) take turns.
create or replace function app.lock_exam_project(exam uuid)
returns public.project
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.project;
begin
  select pr.* into p
  from public.exam e
  join public.project pr on pr.project_id = e.project_id
  where e.exam_id = lock_exam_project.exam and app.may_manage_exams(e.edition_id)
  for update of pr;
  if not found then
    raise exception 'Only staff of this edition can manage its exams.' using errcode = '42501';
  end if;
  return p;
end
$$;
revoke execute on function app.lock_exam_project(uuid) from public, anon, authenticated;

-- Staff create an exam of `project`. `closes_at` defaults to the deadline plus five minutes (open decision 2). Every
-- student of the edition with an account becomes a participant, except those already in an exam of this project
-- whose window meets this one, who stay in theirs. Returns the exam id.
--
-- Requires: the caller may manage the edition's exams, else 42501 (the same for a project that does not exist); the
-- project is not archived, else 23514; the dates in order, else 23514 from the table's checks.
create or replace function app.create_exam(
  project uuid, title text, start timestamptz, deadline timestamptz, closes_at timestamptz default null,
  telemetry boolean default false, auto_submit boolean default true, warn_before bigint[] default '{900,300,60}'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.project;
  eid uuid;
  added bigint;
begin
  select * into p from public.project pr
  where pr.project_id = create_exam.project and app.may_manage_exams(pr.edition_id)
  for update;
  if not found then
    raise exception 'Only staff of this edition can create its exams.' using errcode = '42501';
  end if;
  if p.archived_at is not null then
    raise exception 'This project is archived; restore it before creating an exam.' using errcode = '23514';
  end if;
  insert into public.exam (edition_id, project_id, title, start, deadline, closes_at, telemetry, auto_submit, warn_before,
                           revision, created_by)
  values (p.edition_id, p.project_id, create_exam.title, create_exam.start, create_exam.deadline,
          coalesce(create_exam.closes_at, create_exam.deadline + interval '5 minutes'),
          create_exam.telemetry, create_exam.auto_submit, create_exam.warn_before, 1, (select auth.uid()))
  returning exam_id into eid;

  -- Everyone, then out again whoever that puts in two exams at once, so that overlapping is decided in one place.
  insert into public.exam_participant (exam_id, user_id, revision)
  select eid, en.user_id, 1
  from public.enrollment en
  where en.edition_id = p.edition_id and en.role = 'student' and en.user_id is not null;
  delete from public.exam_participant ep where ep.exam_id = eid and app.exam_overlaps(eid, ep.user_id);
  select count(*) into added from public.exam_participant ep where ep.exam_id = eid;

  perform app.audit('create_exam', jsonb_build_object('exam_id', eid, 'project_id', p.project_id, 'title', create_exam.title,
                                                      'participants', added));
  return eid;
end
$$;
revoke execute on function app.create_exam(uuid, text, timestamptz, timestamptz, timestamptz, boolean, boolean, bigint[]) from public, anon;
grant execute on function app.create_exam(uuid, text, timestamptz, timestamptz, timestamptz, boolean, boolean, bigint[]) to authenticated;

-- Staff replace an exam's title, dates and settings: the Settings form sends them all, and "Start now" or "Delay
-- by" are this with shifted dates. Allowed while it runs (delays and extensions reach the IDE through the settings'
-- `revision`). `closes_at` null means the deadline plus five minutes, as at creation.
--
-- Requires: may manage, else 42501; not closed, else 23514; `telemetry` unchanged once armed (the collector session
-- is made at arming), else 23514; no participant left in two overlapping exams of the project, else 23514.
create or replace function app.edit_exam(
  exam uuid, title text, start timestamptz, deadline timestamptz, closes_at timestamptz,
  telemetry boolean, auto_submit boolean, warn_before bigint[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  x public.exam;
  rev bigint;
begin
  perform app.lock_exam_project(edit_exam.exam);
  select * into x from public.exam e where e.exam_id = edit_exam.exam;
  if x.closed_at is not null then
    raise exception 'This exam is closed; it can no longer be changed.' using errcode = '23514';
  end if;
  if x.armed_at is not null and x.telemetry is distinct from edit_exam.telemetry then
    raise exception 'Telemetry is decided before arming; this exam is armed.' using errcode = '23514';
  end if;
  update public.exam e
  set title = edit_exam.title, start = edit_exam.start, deadline = edit_exam.deadline,
      closes_at = coalesce(edit_exam.closes_at, edit_exam.deadline + interval '5 minutes'),
      telemetry = edit_exam.telemetry, auto_submit = edit_exam.auto_submit, warn_before = edit_exam.warn_before,
      revision = e.revision + 1
  where e.exam_id = edit_exam.exam
  returning e.revision into rev;
  update public.exam_participant ep set revision = rev where ep.exam_id = edit_exam.exam;
  if exists (select 1 from public.exam_participant ep where ep.exam_id = edit_exam.exam and app.exam_overlaps(edit_exam.exam, ep.user_id)) then
    raise exception 'With these dates a participant would sit two exams of this project at once.' using errcode = '23514';
  end if;
  perform app.audit('edit_exam', jsonb_build_object('exam_id', edit_exam.exam, 'title', edit_exam.title, 'start', edit_exam.start,
                                                    'deadline', edit_exam.deadline, 'closes_at', edit_exam.closes_at,
                                                    'telemetry', edit_exam.telemetry, 'auto_submit', edit_exam.auto_submit,
                                                    'warn_before', edit_exam.warn_before));
end
$$;
revoke execute on function app.edit_exam(uuid, text, timestamptz, timestamptz, timestamptz, boolean, boolean, bigint[]) from public, anon;
grant execute on function app.edit_exam(uuid, text, timestamptz, timestamptz, timestamptz, boolean, boolean, bigint[]) to authenticated;

-- Staff add `participant` to an exam, or change their extra time. Allowed while the exam runs (an extension).
--
-- Requires: may manage, else 42501; not closed, else 23514; `participant` a student of the edition, else 23514; not
-- then in two overlapping exams of the project, else 23514; extra time not negative, else 23514 from the table.
create or replace function app.set_participant(exam uuid, participant uuid, extra_time interval default interval '0')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  x public.exam;
  rev bigint;
begin
  perform app.lock_exam_project(set_participant.exam);
  select * into x from public.exam e where e.exam_id = set_participant.exam;
  if x.closed_at is not null then
    raise exception 'This exam is closed; its participants can no longer change.' using errcode = '23514';
  end if;
  if not exists (select 1 from public.enrollment en
                 where en.edition_id = x.edition_id and en.user_id = set_participant.participant and en.role = 'student') then
    raise exception 'Only a student of this edition can sit its exams.' using errcode = '23514';
  end if;
  update public.exam e set revision = e.revision + 1 where e.exam_id = x.exam_id returning e.revision into rev;
  insert into public.exam_participant (exam_id, user_id, extra_time, revision)
  values (x.exam_id, set_participant.participant, coalesce(set_participant.extra_time, interval '0'), rev)
  on conflict (exam_id, user_id) do update set extra_time = excluded.extra_time, revision = excluded.revision;
  if app.exam_overlaps(x.exam_id, set_participant.participant) then
    raise exception 'This student would sit two exams of this project at once.' using errcode = '23514';
  end if;
  perform app.audit('set_participant', jsonb_build_object('exam_id', x.exam_id, 'user_id', set_participant.participant,
                                                          'extra_time', coalesce(set_participant.extra_time, interval '0')));
end
$$;
revoke execute on function app.set_participant(uuid, uuid, interval) from public, anon;
grant execute on function app.set_participant(uuid, uuid, interval) to authenticated;

-- Staff remove `participant` from an exam, also while it runs (open decision 5): they stop downloading and
-- submitting as of now. Removing somebody who is not a participant changes nothing and writes nothing. Their
-- submissions keep the exam's id: they are evidence.
--
-- Requires: may manage, else 42501; not closed, else 23514.
create or replace function app.remove_participant(exam uuid, participant uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.lock_exam_project(remove_participant.exam);
  if exists (select 1 from public.exam e where e.exam_id = remove_participant.exam and e.closed_at is not null) then
    raise exception 'This exam is closed; its participants can no longer change.' using errcode = '23514';
  end if;
  delete from public.exam_participant ep where ep.exam_id = remove_participant.exam and ep.user_id = remove_participant.participant;
  if found then
    update public.exam e set revision = e.revision + 1 where e.exam_id = remove_participant.exam;
    perform app.audit('remove_participant', jsonb_build_object('exam_id', remove_participant.exam, 'user_id', remove_participant.participant));
  end if;
end
$$;
revoke execute on function app.remove_participant(uuid, uuid) from public, anon;
grant execute on function app.remove_participant(uuid, uuid) to authenticated;

-- Staff arm an exam: pin the project's newest release, which is what participants download from their start on.
-- Idempotent: arming an armed exam returns the release it pinned and changes nothing, so a resit that needs a newer
-- release is a new exam. Arming after the start is allowed (participants were "waiting for the teacher"). Returns
-- the pinned release.
--
-- Requires: may manage, else 42501; not closed, else 23514; the project not archived, else 23514; a release to pin,
-- else 23514.
create or replace function app.arm_exam(exam uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.project;
  x public.exam;
  rid uuid;
  rev bigint;
begin
  p := app.lock_exam_project(arm_exam.exam);
  select * into x from public.exam e where e.exam_id = arm_exam.exam;
  if x.armed_at is not null then
    return x.release_id;
  end if;
  if x.closed_at is not null then
    raise exception 'This exam is closed; it can no longer be armed.' using errcode = '23514';
  end if;
  if p.archived_at is not null then
    raise exception 'This project is archived; restore it before arming its exam.' using errcode = '23514';
  end if;
  select r.release_id into rid from public.project_release r where r.project_id = p.project_id order by r.seq desc limit 1;
  if rid is null then
    raise exception 'This project has no release yet; publish one before arming the exam.' using errcode = '23514';
  end if;
  update public.exam e set armed_at = now(), release_id = rid, revision = e.revision + 1
  where e.exam_id = x.exam_id returning e.revision into rev;
  update public.exam_participant ep set revision = rev where ep.exam_id = x.exam_id;
  perform app.audit('arm_exam', jsonb_build_object('exam_id', x.exam_id, 'release_id', rid));
  return rid;
end
$$;
revoke execute on function app.arm_exam(uuid) from public, anon;
grant execute on function app.arm_exam(uuid) to authenticated;

-- Staff close an exam: from now on it runs for nobody, whatever its dates, and it can no longer change. Closing a
-- closed exam keeps when it was first closed and writes nothing. An exam that was never armed can be closed too,
-- which is how one is called off once deleting is no longer the right word.
--
-- Requires: may manage, else 42501.
create or replace function app.close_exam(exam uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  rev bigint;
begin
  perform app.lock_exam_project(close_exam.exam);
  update public.exam e set closed_at = now(), revision = e.revision + 1
  where e.exam_id = close_exam.exam and e.closed_at is null
  returning e.revision into rev;
  if found then
    update public.exam_participant ep set revision = rev where ep.exam_id = close_exam.exam;
    perform app.audit('close_exam', jsonb_build_object('exam_id', close_exam.exam));
  end if;
end
$$;
revoke execute on function app.close_exam(uuid) from public, anon;
grant execute on function app.close_exam(uuid) to authenticated;

-- Staff delete an exam that was never armed (R3's Settings tab: "delete while not armed"). An armed exam has been
-- downloaded and may have submissions: it is closed, never deleted.
--
-- Requires: may manage, else 42501; not armed, else 23514.
create or replace function app.delete_exam(exam uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  x public.exam;
begin
  perform app.lock_exam_project(delete_exam.exam);
  select * into x from public.exam e where e.exam_id = delete_exam.exam;
  if x.armed_at is not null then
    raise exception 'This exam is armed; close it instead of deleting it.' using errcode = '23514';
  end if;
  delete from public.exam e where e.exam_id = delete_exam.exam;
  perform app.audit('delete_exam', jsonb_build_object('exam_id', x.exam_id, 'project_id', x.project_id, 'title', x.title));
end
$$;
revoke execute on function app.delete_exam(uuid) from public, anon;
grant execute on function app.delete_exam(uuid) to authenticated;

-- The caller's upcoming and running exams (`GET /api/exams`): those they take part in as a student of the edition,
-- not closed, not of an archived project, from `app.exam_notice()` before their start until their own close. Times
-- are the caller's own. `armed` false at or after the start is "waiting for the teacher"; `running` is what
-- `app.running_exam` says. Title, times and the project's id and slug only, which the student sees anyway once it
-- starts.
create or replace function app.my_exams()
returns table (
  exam_id uuid, edition_id uuid, project_id uuid, project_slug text, title text,
  start timestamptz, deadline timestamptz, closes_at timestamptz, armed boolean, running boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select e.exam_id, e.edition_id, e.project_id, p.slug, e.title, w.start, w.deadline, w.closes_at,
         e.armed_at is not null,
         e.armed_at is not null and w.start <= now()
  from public.exam_participant ep
  join public.exam e on e.exam_id = ep.exam_id
  join public.project p on p.project_id = e.project_id
  cross join lateral app.exam_window_for(e.exam_id, ep.user_id) w
  where ep.user_id = (select auth.uid())
    and app.role_in(e.edition_id) = 'student'
    and e.closed_at is null
    and p.archived_at is null
    and now() >= w.start - app.exam_notice()
    and now() < w.closes_at
  order by w.start, e.exam_id
$$;
revoke execute on function app.my_exams() from public, anon;
grant execute on function app.my_exams() to authenticated;

-- What `GET /api/exams/:id/settings` returns for the caller (design, contract 1), except the token, which the Worker
-- signs: one row while the caller is a participant and a student of the edition, the project is not archived, and
-- `app.exam_notice()` before their start has come, also after the exam ended, so the IDE learns that it did. No row
-- otherwise. Times are the caller's own; once staff closed the exam, the deadline and close are capped at that
-- moment, so an IDE that knows nothing of closing stops there. `websocket_url` is the collector's student endpoint,
-- null without telemetry or before arming. `refresh_after_sec` is how often the IDE polls (polling is how delays
-- and extensions reach it).
create or replace function app.exam_settings_for(exam uuid)
returns table (
  exam_id uuid, project_id uuid, title text, revision bigint, server_time timestamptz, refresh_after_sec integer,
  start timestamptz, deadline timestamptz, closes_at timestamptz,
  auto_submit boolean, warn_before bigint[], telemetry boolean, websocket_url text, armed boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select e.exam_id, e.project_id, e.title, ep.revision, now(), 60,
         w.start,
         case when e.closed_at is null then w.deadline else least(w.deadline, e.closed_at) end,
         case when e.closed_at is null then w.closes_at else least(w.closes_at, e.closed_at) end,
         e.auto_submit, e.warn_before, e.telemetry,
         case when e.telemetry and e.armed_at is not null then e.websocket_url end,
         e.armed_at is not null
  from public.exam e
  join public.exam_participant ep on ep.exam_id = e.exam_id and ep.user_id = (select auth.uid())
  join public.project p on p.project_id = e.project_id
  cross join lateral app.exam_window_for(e.exam_id, ep.user_id) w
  where e.exam_id = exam_settings_for.exam
    and app.role_in(e.edition_id) = 'student'
    and p.archived_at is null
    and now() >= w.start - app.exam_notice()
$$;
revoke execute on function app.exam_settings_for(uuid) from public, anon;
grant execute on function app.exam_settings_for(uuid) to authenticated;

-- As in 20261203090000, and refused while the project has an exam that is armed and not closed (decided
-- 2026-12-17): archiving hides a project from its students, and an exam they are sitting or about to sit must not
-- vanish under them. Staff close the exam first. The project row is locked first, as every exam write locks it, so
-- an exam cannot be armed between the question and the archiving.
create or replace function app.archive_project(project uuid, archived boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.project p
  where p.project_id = archive_project.project and app.may_edit_projects(p.edition_id)
  for update;
  if not found then
    raise exception 'Only staff of this edition can archive or restore its projects.' using errcode = '42501';
  end if;
  if archive_project.archived and exists (
    select 1 from public.exam e
    where e.project_id = archive_project.project and e.armed_at is not null and e.closed_at is null
  ) then
    raise exception 'This project has an armed exam that is not closed; close the exam before archiving the project.' using errcode = '23514';
  end if;
  update public.project p
  set archived_at = case when archive_project.archived then coalesce(p.archived_at, now()) end
  where p.project_id = archive_project.project;
  perform app.audit('archive_project', jsonb_build_object('project_id', archive_project.project, 'archived', archive_project.archived));
end
$$;

-- Live pages (20261008110000). An exam is staff's to hear about on the edition's staff topic, and each participant's
-- on their own topic, so a student's open page refreshes its Exams section and nobody else's does: the edition topic
-- would tell every student that some exam changed. As there, the payload is the table's name and nothing else.
create or replace function app.signal_exam()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  row_now public.exam := case when tg_op = 'DELETE' then old else new end;
  who uuid;
begin
  perform app.signal('edition:' || row_now.edition_id || ':staff', tg_table_name);
  for who in select ep.user_id from public.exam_participant ep where ep.exam_id = row_now.exam_id loop
    perform app.signal('user:' || who, tg_table_name);
  end loop;
  return null;
end
$$;
revoke execute on function app.signal_exam() from public, anon, authenticated;
create trigger exam_signal after insert or update or delete on public.exam
  for each row execute function app.signal_exam();

-- Participants change many at once (an exam's creation, every revision bump), so these fire once per statement and
-- say each thing once: the staff topic of each edition touched, and each participant's own topic. An exam deleted
-- with its participants has no edition left to read here; its own trigger has told staff.
create or replace function app.signal_exam_participant()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  t text;
begin
  if tg_op = 'DELETE' then
    for t in
      select distinct 'edition:' || e.edition_id || ':staff' from old_rows o join public.exam e on e.exam_id = o.exam_id
      union select distinct 'user:' || o.user_id from old_rows o
    loop
      perform app.signal(t, tg_table_name);
    end loop;
  else
    for t in
      select distinct 'edition:' || e.edition_id || ':staff' from new_rows n join public.exam e on e.exam_id = n.exam_id
      union select distinct 'user:' || n.user_id from new_rows n
    loop
      perform app.signal(t, tg_table_name);
    end loop;
  end if;
  return null;
end
$$;
revoke execute on function app.signal_exam_participant() from public, anon, authenticated;
create trigger exam_participant_signal_insert after insert on public.exam_participant
  referencing new table as new_rows for each statement execute function app.signal_exam_participant();
create trigger exam_participant_signal_update after update on public.exam_participant
  referencing new table as new_rows for each statement execute function app.signal_exam_participant();
create trigger exam_participant_signal_delete after delete on public.exam_participant
  referencing old table as old_rows for each statement execute function app.signal_exam_participant();
