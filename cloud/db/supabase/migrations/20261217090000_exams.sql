-- Exams: a project that is sat as an exam, with participants, a pinned release and exam settings (docs/exams/design.md,
-- "Registry model"; docs/exams/plan.md, R1, R3b and R7).
--
-- A project has at most one exam, and the exam is an extension of its project: `exam` is keyed by `project_id`, has
-- no id, title or dates of its own, and `exam_participant` is keyed by `(project_id, user_id)`. The exam's start,
-- deadline and close are the project's `available_after`, `deadline` and `closes_at`; its title is the project's.
-- Later an exam becomes a kind of project, and folding this table into `project` is then a matter of moving columns.
-- (A first version of this migration, never deployed, had several exams per project, each with its own id, title and
-- dates, and an overlap check to keep a student out of two at once. It was rewritten in place, plan R7.)
--
-- Only what a teacher did is stored: `ready_at`, `closed_at`. Whether an exam is upcoming, running or over follows
-- from the time, as lateness already does (20261007120000), so that moving a date moves everything with it.
--
-- What a project with an exam means for its students, and why it is decided here. The project's plain window rule no
-- longer applies to them: they see it, download its starter and submit only as participants of the exam, once it is
-- ready and while it is not closed, within their own window (the project's, moved by their start shift and lengthened by their extra time).
-- Without that, every student of the edition would see an exam project as soon as its window opened, ready or not,
-- participant or not. The IDE's routes do not change (`/api/projects/:id/starter`, `/api/projects/:id/submissions`):
-- `app.project_open`, `app.can_submit`, `app.current_starter`, `app.current_release`, `app.release_starter`,
-- `app.deadline_of` and `app.submit_refusal` follow the exam. During it a participant downloads the release pinned
-- when it was marked ready, not the newest (a push during the exam never changes what they get). A project without an exam
-- is exactly as before.
--
-- Which starter a student gets is decided in `app.current_starter` (and its twins, which must agree with it) from
-- `app.running_exam`, which asks `app.exam_window_for`. The project storage change edits those, not the routes (plan,
-- "Coordination with the project storage change"); the pgTAP file `exams.test.sql` is the contract it keeps green.
--
-- Two ways change an exam's dates: `app.edit_exam`, and the project's own Settings form, which updates `project`
-- directly under its policy. The trigger `project_exam_dates` makes both obey the same rules (refused once the exam is
-- closed, all three dates required and in order) and tell the IDE (every participant's revision moves).
--
-- Archiving (decided 2026-12-17): a project cannot be archived while its exam is ready and not closed; staff close it
-- first. An archived project's exam counts for nobody (no listing, no download, no submission) and cannot be marked ready;
-- restoring brings it back as it was, and the purge deletes it with the project. Marking it ready needs a release to pin
-- (decided 2026-12-17): without one it is refused.
--
-- The collector's columns (`session_ref`, `websocket_url`, `dashboard_url`) and the archive's (`archive_key`,
-- `archive_sha256`) are added now and written by nothing yet, so phases 3 and 4 need no migration of their own.

set local lock_timeout = '10s';
set local statement_timeout = '5min';

-- How a submission was made: by the student, or by the IDE at their deadline. A claim the IDE makes, recorded as
-- sent; it decides nothing.
create type app.submission_trigger as enum ('manual', 'auto');

create table public.exam (
  -- The exam is its project's: one at most, found by the project's id everywhere, inside the database and out.
  project_id     uuid primary key,
  -- As in `submission`: the pair references the project, so policies and realtime topics read the edition without a
  -- join, and the two cannot disagree. Dropped when the table is folded into `project`.
  edition_id     uuid not null,
  telemetry      boolean not null default false,
  auto_submit    boolean not null default true,
  -- Seconds before the deadline at which the IDE warns. Empty means no warnings.
  warn_before    bigint[] not null default '{900,300,60}'
    check (0 < all (warn_before) and array_position(warn_before, null) is null),
  -- The release students download, pinned by `app.mark_exam_ready` and never changed after.
  release_id     uuid,
  ready_at       timestamptz,
  closed_at      timestamptz,
  -- Counts every change to the exam, its dates or its participants; each participant's `revision` is the value of the
  -- last change that touched them, which is the settings' `revision` (design, contract 1).
  revision       bigint not null default 0,
  -- From the collector, when it is marked ready with telemetry (phase 3).
  session_ref    text,
  websocket_url  text,
  dashboard_url  text,
  -- The collector's archive once fetched into the bucket (phase 4). A key, never a URL (cloud/CLAUDE.md).
  archive_key    text unique,
  archive_sha256 bytea check (octet_length(archive_sha256) = 32),
  created_by     uuid not null references public.app_user (user_id) on delete restrict,
  created_at     timestamptz not null default now(),
  -- Ready means pinned, and the other way round.
  constraint exam_ready_pins check ((ready_at is null) = (release_id is null)),
  -- Cascade: an exam belongs to its project, and goes when the project is deleted.
  foreign key (edition_id, project_id) references public.project (edition_id, project_id) on delete cascade,
  -- The pinned release is one of the exam's own project. No action rather than restrict: deleting the project
  -- cascades to its releases and its exam in one statement, and only a check at the statement's end sees both gone.
  foreign key (project_id, release_id) references public.project_release (project_id, release_id)
);

-- Who sits an exam. Filled with the edition's students when the exam is made; staff remove some or give extra time
-- or another start. Only people with an account: an enrolment still waiting for its first login has no user id, and
-- staff add that student once they have logged in.
create table public.exam_participant (
  project_id  uuid not null references public.exam (project_id) on delete cascade,
  user_id     uuid not null references public.app_user (user_id) on delete cascade,
  -- Added to the deadline and to the close, never to the start.
  extra_time  interval not null default interval '0' check (extra_time >= interval '0'),
  -- Moves this student's whole window (start, deadline and close; open decision 9): somebody who sits in another
  -- room, arrives later, or starts early under a support arrangement, so negative is allowed. The student keeps the
  -- exam's length; extra time lengthens it separately. (R3b, folded in here.)
  start_shift interval not null default interval '0',
  revision    bigint not null default 0,
  primary key (project_id, user_id)
);
-- What `app.my_exams` asks: "which exams do I sit?", from the participant's side.
create index exam_participant_by_user on public.exam_participant (user_id, project_id);

alter table public.exam             enable row level security;
alter table public.exam_participant enable row level security;
revoke all on public.exam, public.exam_participant from public, anon, authenticated;

-- How a submission was made. The client's to say, 'manual' when it says nothing (`app.stamp_submission`). A submission
-- to a project with an exam is a submission to that exam: there is no exam column to stamp.
alter table public.submission add column trigger app.submission_trigger not null default 'manual';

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
-- come from `app.exam_window_for`, and nobody else's extra time or shift is theirs to know.
create policy exam_participant_read on public.exam_participant for select to authenticated using (
  exists (select 1 from public.exam e where e.project_id = exam_participant.project_id and app.is_staff(e.edition_id))
);

grant select on public.exam, public.exam_participant to authenticated;

-- Returns whether `project` has an exam, for somebody enrolled in its edition; false for anybody else, and for a
-- project that does not exist. The fork every student rule below takes: with an exam, the exam's rule only.
--
-- Security definer, because a student cannot read `exam`; executable by `authenticated` because `app.project_open`,
-- which the project policy calls as the caller, asks it.
create or replace function app.has_exam(project uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.exam e
    where e.project_id = has_exam.project and app.role_in(e.edition_id) is not null
  )
$$;
revoke execute on function app.has_exam(uuid) from public, anon;
grant execute on function app.has_exam(uuid) to authenticated;

-- One participant's own times in the exam of `project`: the project's window moved by their start shift, with their
-- extra time added to the deadline and the close. No row when they are not a participant, and none unless the caller
-- is that participant or staff of the edition. Nothing else here knows how the shift and extra time apply: every
-- question about a student's exam times asks this.
--
-- Security definer: a student cannot read `exam_participant`, and this is how they read their own times.
create or replace function app.exam_window_for(project uuid, participant uuid)
returns table (start timestamptz, deadline timestamptz, closes_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select p.available_after + ep.start_shift,
         p.deadline + ep.start_shift + ep.extra_time,
         p.closes_at + ep.start_shift + ep.extra_time
  from public.exam e
  join public.project p on p.project_id = e.project_id
  join public.exam_participant ep on ep.project_id = e.project_id
  where e.project_id = exam_window_for.project
    and ep.user_id = exam_window_for.participant
    and (ep.user_id = (select auth.uid()) or app.is_staff(e.edition_id))
$$;
revoke execute on function app.exam_window_for(uuid, uuid) from public, anon;
grant execute on function app.exam_window_for(uuid, uuid) to authenticated;

-- Returns whether the exam of `project` runs for the caller now: they are a student of the edition and a participant,
-- the exam is ready and not closed, the project is not archived, and now is in their own window, from their start to
-- their close. False for a project without an exam. The one definition of "running"; everything that lets a student
-- at an exam project asks it.
--
-- Security definer, as `app.exam_window_for`. Executable by `authenticated` because `app.project_open` asks it; it
-- tells a student only about their own exam.
create or replace function app.running_exam(project uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.exam e
    join public.project p on p.project_id = e.project_id
    cross join lateral app.exam_window_for(e.project_id, (select auth.uid())) w
    where e.project_id = running_exam.project
      and e.ready_at is not null
      and e.closed_at is null
      and p.archived_at is null
      and app.role_in(e.edition_id) = 'student'
      and w.start <= now() and now() < w.closes_at
  )
$$;
revoke execute on function app.running_exam(uuid) from public, anon;
grant execute on function app.running_exam(uuid) to authenticated;

-- Returns whether the caller, as a student, may see `project` now: enrolled as a student, not archived, and then for
-- a project with an exam, that exam running for them; for any other, its window open. Replaces the four-argument
-- version (20261203090000), which could not ask about exams because it was not told which project it was asked about.
create or replace function app.project_open(project uuid, edition uuid, available_after timestamptz, closes_at timestamptz, archived_at timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select archived_at is null
     and app.role_in(edition) = 'student'
     and case when app.has_exam(project) then app.running_exam(project)
              else app.window_open(available_after, closes_at) end
$$;
revoke execute on function app.project_open(uuid, uuid, timestamptz, timestamptz, timestamptz) from public, anon;
grant execute on function app.project_open(uuid, uuid, timestamptz, timestamptz, timestamptz) to authenticated;

drop policy project_read on public.project;
create policy project_read on public.project for select to authenticated using (
  app.is_staff(edition_id) or app.project_open(project_id, edition_id, available_after, closes_at, archived_at)
);

-- As in 20261203090000, under the new predicate: for an exam project, while the exam runs for them; a participant past
-- their own close is refused even if the project's window is still open (their own may have closed earlier).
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

-- The starter a student may download now. Staff always get the newest. For a project with an exam, a student gets
-- the release pinned when it was marked ready, and only while the exam runs for them, whatever has been published since;
-- for any other project, as in 20261203090000, the newest while it is open to them. The one place that decides which
-- starter a student gets.
create or replace function app.current_starter(project uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when app.is_staff(p.edition_id) or (e.project_id is null and app.project_open(p.project_id, p.edition_id, p.available_after, p.closes_at, p.archived_at)) then (
      select r.starter_key from public.project_release r where r.project_id = p.project_id order by r.seq desc limit 1
    )
    when e.project_id is not null and app.running_exam(p.project_id) then (
      select r.starter_key from public.project_release r where r.release_id = e.release_id
    )
  end
  from public.project p
  left join public.exam e on e.project_id = p.project_id
  where p.project_id = current_starter.project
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
    when app.is_staff(p.edition_id) or (e.project_id is null and app.project_open(p.project_id, p.edition_id, p.available_after, p.closes_at, p.archived_at)) then (
      select r.release_id from public.project_release r where r.project_id = p.project_id order by r.seq desc limit 1
    )
    when e.project_id is not null and app.running_exam(p.project_id) then e.release_id
  end
  from public.project p
  left join public.exam e on e.project_id = p.project_id
  where p.project_id = current_release.project
$$;

-- The starter of `release`, as in 20261203090000, except that for a project with an exam a student gets the pinned
-- release's starter while the exam runs for them, and no other: the release ids a student holds from an earlier
-- exercise must not open another version during the exam.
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
  left join public.exam e on e.project_id = p.project_id
  where r.release_id = release_starter.release
    and (
      app.is_staff(p.edition_id)
      or (e.project_id is null and app.project_open(p.project_id, p.edition_id, p.available_after, p.closes_at, p.archived_at))
      or (e.project_id is not null and r.release_id = e.release_id and app.running_exam(p.project_id))
    )
$$;

-- The deadline of `project` for the caller. Staff get the project's. For a project with an exam, a student gets their
-- own (`app.exam_window_for`) while the exam runs for them or once they have submitted to it, and nothing if they are
-- not a participant; for any other project, as in 20261203090000. Staff ask a submission's lateness with
-- `app.exam_window_for(submission.project_id, submission.author_id)`.
create or replace function app.deadline_of(project uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when app.is_staff(p.edition_id) then p.deadline
    when e.project_id is not null then (
      select w.deadline from app.exam_window_for(p.project_id, (select auth.uid())) w
      where app.running_exam(p.project_id)
         or (p.archived_at is null
             and exists (select 1 from public.submission s where s.project_id = p.project_id and s.author_id = (select auth.uid())))
    )
    when app.project_open(p.project_id, p.edition_id, p.available_after, p.closes_at, p.archived_at)
      or (p.archived_at is null
          and exists (select 1 from public.submission s where s.project_id = p.project_id and s.author_id = (select auth.uid())))
      then p.deadline
  end
  from public.project p
  left join public.exam e on e.project_id = p.project_id
  where p.project_id = deadline_of.project
$$;

-- As in 20261203090000, with exams. For a project with an exam a student is told about the exam, never the project's
-- own window: nothing while it runs for them; 'not_open' at their own start while it is upcoming or not yet ready;
-- 'closed' at their own close (or when staff closed it) once it is over; 'not_open' with no date for a student who is
-- not a participant, as for a draft. The reasons stay the three the Worker knows.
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
        when x.project_id is not null then
          case
            when app.running_exam(p.project_id) then null
            when w.closes_at is null then 'not_open'
            when x.closed_at is not null or w.closes_at <= now() then 'closed'
            else 'not_open'
          end
        when app.window_open(p.available_after, p.closes_at) then null
        when p.closes_at is not null and p.closes_at <= now() then 'closed'
        else 'not_open'
      end as reason,
      case
        when m.role <> 'student' or p.archived_at is not null then null
        when x.project_id is not null then
          case
            when w.closes_at is null then null
            when x.closed_at is not null or w.closes_at <= now() then least(w.closes_at, x.closed_at)
            else w.start
          end
        when p.closes_at is not null and p.closes_at <= now() then p.closes_at
        else p.available_after
      end as at,
      m.role, e.title as course_title, e.label as edition_label
    from public.project p
    join public.course_edition e on e.edition_id = p.edition_id
    cross join lateral (select app.role_in(p.edition_id) as role) m
    left join public.exam x on x.project_id = p.project_id
    left join lateral app.exam_window_for(p.project_id, (select auth.uid())) w on true
    where p.project_id = submit_refusal.project
      and m.role is not null
  ) r
  where r.reason is not null
$$;

-- Nothing calls the four-argument version any more (every caller was replaced above, and the Worker never called
-- it); left in place it would be a second answer to "may this student see it?" that ignores exams.
-- squawk-ignore ban-drop-function
drop function app.project_open(uuid, timestamptz, timestamptz, timestamptz);

-- As in 20261021130000, and the trigger column, which is the client's to say: 'manual' when it says nothing.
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
  new.trigger := coalesce(new.trigger, 'manual');
  return new;
end
$$;
revoke execute on function app.stamp_submission() from public, anon, authenticated;

-- An exam project's dates are the exam's, whichever way they change: through `app.edit_exam`, or the project's own
-- Settings form, which updates `project` directly under its policy. So the rules live on the row, not in one of the
-- two paths: once the exam is closed its dates no longer move (they say when it ran); an exam always has a start, a
-- deadline and a close, in that order (open decision 2), where an ordinary project may leave any of them empty; and
-- every participant's revision moves, so their IDE picks the new times up at its next poll, while the exam's own
-- trigger tells staff and participants that it changed, as every exam change does. A project without an exam is not
-- touched.
--
-- Security definer: the caller may update the project, but not `exam` or `exam_participant`. Runs as the project row
-- is written, with it locked, so it takes turns with the exam writes, which lock the project row first.
create or replace function app.guard_exam_dates()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  x public.exam;
  rev bigint;
begin
  if (new.available_after, new.deadline, new.closes_at) is not distinct from (old.available_after, old.deadline, old.closes_at) then
    return new;
  end if;
  select * into x from public.exam e where e.project_id = new.project_id for update;
  if not found then
    return new;
  end if;
  if x.closed_at is not null then
    raise exception 'This exam is closed; its dates can no longer change.' using errcode = '23514';
  end if;
  if new.available_after is null or new.deadline is null or new.closes_at is null then
    raise exception 'An exam needs a start, a deadline and a close.' using errcode = '23514';
  end if;
  if not (new.available_after < new.deadline and new.deadline <= new.closes_at) then
    raise exception 'An exam''s deadline comes after its start, and its close not before its deadline.' using errcode = '23514';
  end if;
  update public.exam e set revision = e.revision + 1 where e.project_id = new.project_id returning e.revision into rev;
  update public.exam_participant ep set revision = rev where ep.project_id = new.project_id;
  perform app.audit('move_exam', jsonb_build_object('project_id', new.project_id, 'start', new.available_after,
                                                    'deadline', new.deadline, 'closes_at', new.closes_at));
  return new;
end
$$;
revoke execute on function app.guard_exam_dates() from public, anon, authenticated;
create trigger project_exam_dates before update of available_after, deadline, closes_at on public.project
  for each row execute function app.guard_exam_dates();

-- Locks `project`, if it has an exam and the caller may manage the edition's exams, and returns the project row;
-- raises 42501 otherwise, the same for a project that does not exist or has no exam. Every exam write but its
-- creation starts here, so concurrent writes to one exam (and archiving its project, and moving its dates) take
-- turns.
create or replace function app.lock_exam_project(project uuid)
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
  where e.project_id = lock_exam_project.project and app.may_manage_exams(e.edition_id)
  for update of pr;
  if not found then
    raise exception 'Only staff of this edition can manage its exams.' using errcode = '42501';
  end if;
  return p;
end
$$;
revoke execute on function app.lock_exam_project(uuid) from public, anon, authenticated;

-- Staff make `project` an exam: its window becomes the exam's start, deadline and close (`closes_at` null is the
-- deadline plus five minutes, open decision 2), and every student of the edition with an account becomes a
-- participant. From then on the project's students see it only through the exam.
--
-- Requires: the caller may manage the edition's exams, else 42501 (the same for a project that does not exist); the
-- project is not archived and has no exam yet, else 23514; a start and a deadline, in order, else 23514.
create or replace function app.create_exam(
  project uuid, start timestamptz, deadline timestamptz, closes_at timestamptz default null,
  telemetry boolean default false, auto_submit boolean default true, warn_before bigint[] default '{900,300,60}'
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.project;
  added bigint;
begin
  select * into p from public.project pr
  where pr.project_id = create_exam.project and app.may_manage_exams(pr.edition_id)
  for update;
  if not found then
    raise exception 'Only staff of this edition can make its projects exams.' using errcode = '42501';
  end if;
  if p.archived_at is not null then
    raise exception 'This project is archived; restore it before making it an exam.' using errcode = '23514';
  end if;
  if exists (select 1 from public.exam e where e.project_id = p.project_id) then
    raise exception 'This project is already an exam.' using errcode = '23514';
  end if;
  if create_exam.start is null or create_exam.deadline is null then
    raise exception 'An exam needs a start and a deadline.' using errcode = '23514';
  end if;
  -- Before the exam row exists, so `project_exam_dates` lets the move through; the order is then checked by the
  -- project's own constraints, and by the trigger on every later move.
  update public.project pr
  set available_after = create_exam.start, deadline = create_exam.deadline,
      closes_at = coalesce(create_exam.closes_at, create_exam.deadline + interval '5 minutes')
  where pr.project_id = p.project_id;
  insert into public.exam (project_id, edition_id, telemetry, auto_submit, warn_before, revision, created_by)
  values (p.project_id, p.edition_id, create_exam.telemetry, create_exam.auto_submit, create_exam.warn_before, 1, (select auth.uid()));

  insert into public.exam_participant (project_id, user_id, revision)
  select p.project_id, en.user_id, 1
  from public.enrollment en
  where en.edition_id = p.edition_id and en.role = 'student' and en.user_id is not null;
  get diagnostics added = row_count;

  perform app.audit('create_exam', jsonb_build_object('project_id', p.project_id, 'start', create_exam.start,
                                                      'deadline', create_exam.deadline, 'participants', added));
end
$$;
revoke execute on function app.create_exam(uuid, timestamptz, timestamptz, timestamptz, boolean, boolean, bigint[]) from public, anon;
grant execute on function app.create_exam(uuid, timestamptz, timestamptz, timestamptz, boolean, boolean, bigint[]) to authenticated;

-- Staff replace the exam's dates (the project's window) and settings: the Exam tab's Settings form sends them all,
-- and "Start now" or "Delay by" are this with shifted dates. Allowed while it runs (delays and extensions reach the
-- IDE through the settings' `revision`). `closes_at` null means the deadline plus five minutes, as at creation.
--
-- Requires: may manage, else 42501; not closed, else 23514; `telemetry` unchanged once ready (the collector session
-- is made when it is marked ready), else 23514; the dates in order, else 23514 (`project_exam_dates`).
create or replace function app.edit_exam(
  project uuid, start timestamptz, deadline timestamptz, closes_at timestamptz,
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
  perform app.lock_exam_project(edit_exam.project);
  select * into x from public.exam e where e.project_id = edit_exam.project;
  if x.closed_at is not null then
    raise exception 'This exam is closed; it can no longer be changed.' using errcode = '23514';
  end if;
  if x.ready_at is not null and x.telemetry is distinct from edit_exam.telemetry then
    raise exception 'Telemetry is decided before the exam is marked ready, and this one is.' using errcode = '23514';
  end if;
  update public.project pr
  set available_after = edit_exam.start, deadline = edit_exam.deadline,
      closes_at = coalesce(edit_exam.closes_at, edit_exam.deadline + interval '5 minutes')
  where pr.project_id = edit_exam.project;
  update public.exam e
  set telemetry = edit_exam.telemetry, auto_submit = edit_exam.auto_submit, warn_before = edit_exam.warn_before,
      revision = e.revision + 1
  where e.project_id = edit_exam.project
  returning e.revision into rev;
  update public.exam_participant ep set revision = rev where ep.project_id = edit_exam.project;
  perform app.audit('edit_exam', jsonb_build_object('project_id', edit_exam.project, 'start', edit_exam.start,
                                                    'deadline', edit_exam.deadline, 'closes_at', edit_exam.closes_at,
                                                    'telemetry', edit_exam.telemetry, 'auto_submit', edit_exam.auto_submit,
                                                    'warn_before', edit_exam.warn_before));
end
$$;
revoke execute on function app.edit_exam(uuid, timestamptz, timestamptz, timestamptz, boolean, boolean, bigint[]) from public, anon;
grant execute on function app.edit_exam(uuid, timestamptz, timestamptz, timestamptz, boolean, boolean, bigint[]) to authenticated;

-- Staff add `participant` to the exam of `project`, or change their extra time and start shift. Allowed while the
-- exam runs (an extension, a late arrival).
--
-- Requires: may manage, else 42501; not closed, else 23514; `participant` a student of the edition, else 23514; extra
-- time not negative, else 23514 from the table.
create or replace function app.set_participant(
  project uuid, participant uuid, extra_time interval default interval '0', start_shift interval default interval '0'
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
  perform app.lock_exam_project(set_participant.project);
  select * into x from public.exam e where e.project_id = set_participant.project;
  if x.closed_at is not null then
    raise exception 'This exam is closed; its participants can no longer change.' using errcode = '23514';
  end if;
  if not exists (select 1 from public.enrollment en
                 where en.edition_id = x.edition_id and en.user_id = set_participant.participant and en.role = 'student') then
    raise exception 'Only a student of this edition can sit its exams.' using errcode = '23514';
  end if;
  update public.exam e set revision = e.revision + 1 where e.project_id = x.project_id returning e.revision into rev;
  insert into public.exam_participant (project_id, user_id, extra_time, start_shift, revision)
  values (x.project_id, set_participant.participant, coalesce(set_participant.extra_time, interval '0'),
          coalesce(set_participant.start_shift, interval '0'), rev)
  on conflict (project_id, user_id) do update
    set extra_time = excluded.extra_time, start_shift = excluded.start_shift, revision = excluded.revision;
  perform app.audit('set_participant', jsonb_build_object('project_id', x.project_id, 'user_id', set_participant.participant,
                                                          'extra_time', coalesce(set_participant.extra_time, interval '0'),
                                                          'start_shift', coalesce(set_participant.start_shift, interval '0')));
end
$$;
revoke execute on function app.set_participant(uuid, uuid, interval, interval) from public, anon;
grant execute on function app.set_participant(uuid, uuid, interval, interval) to authenticated;

-- Staff remove `participant` from the exam of `project`, also while it runs (open decision 5): they stop seeing,
-- downloading and submitting as of now. Removing somebody who is not a participant changes nothing and writes
-- nothing. Their submissions stay: they are evidence.
--
-- Requires: may manage, else 42501; not closed, else 23514.
create or replace function app.remove_participant(project uuid, participant uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.lock_exam_project(remove_participant.project);
  if exists (select 1 from public.exam e where e.project_id = remove_participant.project and e.closed_at is not null) then
    raise exception 'This exam is closed; its participants can no longer change.' using errcode = '23514';
  end if;
  delete from public.exam_participant ep where ep.project_id = remove_participant.project and ep.user_id = remove_participant.participant;
  if found then
    update public.exam e set revision = e.revision + 1 where e.project_id = remove_participant.project;
    perform app.audit('remove_participant', jsonb_build_object('project_id', remove_participant.project, 'user_id', remove_participant.participant));
  end if;
end
$$;
revoke execute on function app.remove_participant(uuid, uuid) from public, anon;
grant execute on function app.remove_participant(uuid, uuid) to authenticated;

-- Staff mark the exam of `project` ready: pin the project's newest release, which is what participants download from their
-- start on. Idempotent: marking a ready exam ready returns the release it pinned and changes nothing. Marking it ready after the start
-- is allowed (participants were "waiting for the teacher"). Returns the pinned release.
--
-- Requires: may manage, else 42501; not closed, else 23514; the project not archived, else 23514; a release to pin,
-- else 23514.
create or replace function app.mark_exam_ready(project uuid)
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
  p := app.lock_exam_project(mark_exam_ready.project);
  select * into x from public.exam e where e.project_id = mark_exam_ready.project;
  if x.ready_at is not null then
    return x.release_id;
  end if;
  if x.closed_at is not null then
    raise exception 'This exam is closed; it can no longer be marked ready.' using errcode = '23514';
  end if;
  if p.archived_at is not null then
    raise exception 'This project is archived; restore it before marking its exam ready.' using errcode = '23514';
  end if;
  select r.release_id into rid from public.project_release r where r.project_id = p.project_id order by r.seq desc limit 1;
  if rid is null then
    raise exception 'This project has no release yet; publish one before marking the exam ready.' using errcode = '23514';
  end if;
  update public.exam e set ready_at = now(), release_id = rid, revision = e.revision + 1
  where e.project_id = x.project_id returning e.revision into rev;
  update public.exam_participant ep set revision = rev where ep.project_id = x.project_id;
  perform app.audit('mark_exam_ready', jsonb_build_object('project_id', x.project_id, 'release_id', rid));
  return rid;
end
$$;
revoke execute on function app.mark_exam_ready(uuid) from public, anon;
grant execute on function app.mark_exam_ready(uuid) to authenticated;

-- Staff close the exam of `project`: from now on it runs for nobody, whatever its dates, and neither it nor its dates
-- change any more. Closing a closed exam keeps when it was first closed and writes nothing. An exam that was never
-- marked ready can be closed too, which is how one is called off once deleting is no longer the right word.
--
-- Requires: may manage, else 42501.
create or replace function app.close_exam(project uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  rev bigint;
begin
  perform app.lock_exam_project(close_exam.project);
  update public.exam e set closed_at = now(), revision = e.revision + 1
  where e.project_id = close_exam.project and e.closed_at is null
  returning e.revision into rev;
  if found then
    update public.exam_participant ep set revision = rev where ep.project_id = close_exam.project;
    perform app.audit('close_exam', jsonb_build_object('project_id', close_exam.project));
  end if;
end
$$;
revoke execute on function app.close_exam(uuid) from public, anon;
grant execute on function app.close_exam(uuid) to authenticated;

-- Staff turn `project` back into an ordinary project, while its exam was never marked ready: the exam and its participants
-- go, the project and its window stay, and from then on the window alone decides who sees it, as for any project.
-- A ready exam has been downloaded and may have submissions: it is closed, never deleted.
--
-- Requires: may manage, else 42501; not ready, else 23514.
create or replace function app.delete_exam(project uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  x public.exam;
begin
  perform app.lock_exam_project(delete_exam.project);
  select * into x from public.exam e where e.project_id = delete_exam.project;
  if x.ready_at is not null then
    raise exception 'This exam is ready; close it instead of deleting it.' using errcode = '23514';
  end if;
  delete from public.exam e where e.project_id = delete_exam.project;
  perform app.audit('delete_exam', jsonb_build_object('project_id', x.project_id));
end
$$;
revoke execute on function app.delete_exam(uuid) from public, anon;
grant execute on function app.delete_exam(uuid) to authenticated;

-- The caller's upcoming and running exams (`GET /api/exams`): those they take part in as a student of the edition,
-- not closed, not of an archived project, from `app.exam_notice()` before their start until their own close. Times
-- are the caller's own. `ready` false at or after the start is "waiting for the teacher"; `running` is what
-- `app.running_exam` says. The project's id, slug and title and the times only, which the student sees anyway once
-- it starts.
create or replace function app.my_exams()
returns table (
  project_id uuid, edition_id uuid, project_slug text, title text,
  start timestamptz, deadline timestamptz, closes_at timestamptz, ready boolean, running boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select e.project_id, e.edition_id, p.slug, p.title, w.start, w.deadline, w.closes_at,
         e.ready_at is not null,
         e.ready_at is not null and w.start <= now()
  from public.exam_participant ep
  join public.exam e on e.project_id = ep.project_id
  join public.project p on p.project_id = e.project_id
  cross join lateral app.exam_window_for(e.project_id, ep.user_id) w
  where ep.user_id = (select auth.uid())
    and app.role_in(e.edition_id) = 'student'
    and e.closed_at is null
    and p.archived_at is null
    and now() >= w.start - app.exam_notice()
    and now() < w.closes_at
  order by w.start, e.project_id
$$;
revoke execute on function app.my_exams() from public, anon;
grant execute on function app.my_exams() to authenticated;

-- What `GET /api/projects/:id/exam/settings` returns for the caller (design, contract 1), except the token, which the
-- Worker signs: one row while the caller is a participant and a student of the edition, the project is not archived,
-- and `app.exam_notice()` before their start has come, also after the exam ended, so the IDE learns that it did. No
-- row otherwise. Times are the caller's own; once staff closed the exam, the deadline and close are capped at that
-- moment, so an IDE that knows nothing of closing stops there. `websocket_url` is the collector's student endpoint,
-- null without telemetry or before it is marked ready. `refresh_after_sec` is how often the IDE polls (polling is how delays
-- and extensions reach it).
create or replace function app.exam_settings_for(project uuid)
returns table (
  project_id uuid, title text, revision bigint, server_time timestamptz, refresh_after_sec integer,
  start timestamptz, deadline timestamptz, closes_at timestamptz,
  auto_submit boolean, warn_before bigint[], telemetry boolean, websocket_url text, ready boolean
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
         e.auto_submit, e.warn_before, e.telemetry,
         case when e.telemetry and e.ready_at is not null then e.websocket_url end,
         e.ready_at is not null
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

-- As in 20261203090000, and refused while the project's exam is ready and not closed (decided 2026-12-17): archiving
-- hides a project from its students, and an exam they are sitting or about to sit must not vanish under them. Staff
-- close the exam first. The project row is locked first, as every exam write locks it, so the exam cannot be marked ready
-- between the question and the archiving.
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
    where e.project_id = archive_project.project and e.ready_at is not null and e.closed_at is null
  ) then
    raise exception 'This project has a ready exam that is not closed; close the exam before archiving the project.' using errcode = '23514';
  end if;
  update public.project p
  set archived_at = case when archive_project.archived then coalesce(p.archived_at, now()) end
  where p.project_id = archive_project.project;
  perform app.audit('archive_project', jsonb_build_object('project_id', archive_project.project, 'archived', archive_project.archived));
end
$$;

-- Live pages (20261008110000). As there, with an exam project kept off the edition's student topic: its students hear
-- about it through the exam's own signals below, on their own topics, and the rest of the class has no reason to
-- hear that it changed. A deleted project's exam may already be gone, which only means the edition topic hears it.
create or replace function app.signal_project()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  row_now public.project := case when tg_op = 'DELETE' then old else new end;
  visible boolean :=
       (tg_op <> 'INSERT' and app.window_open(old.available_after, old.closes_at))
    or (tg_op <> 'DELETE' and app.window_open(new.available_after, new.closes_at));
begin
  perform app.signal('edition:' || row_now.edition_id || ':staff', tg_table_name);
  if visible and not exists (select 1 from public.exam e where e.project_id = row_now.project_id) then
    perform app.signal('edition:' || row_now.edition_id, tg_table_name);
  end if;
  return null;
end
$$;

-- As in 20261008110000, and an exam project's release is staff's alone: participants download the pinned release,
-- which a new one does not change.
create or replace function app.signal_release()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  p public.project;
begin
  select * into p from public.project where project_id = new.project_id;
  perform app.signal('edition:' || p.edition_id || ':staff', tg_table_name);
  if app.window_open(p.available_after, p.closes_at) and not exists (select 1 from public.exam e where e.project_id = p.project_id) then
    perform app.signal('edition:' || p.edition_id, tg_table_name);
  end if;
  return null;
end
$$;

-- An exam is staff's to hear about on the edition's staff topic, and each participant's on their own topic, so a
-- student's open page refreshes its Exams section and nobody else's does: the edition topic would tell every student
-- that some exam changed. As there, the payload is the table's name and nothing else.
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
  for who in select ep.user_id from public.exam_participant ep where ep.project_id = row_now.project_id loop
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
      select distinct 'edition:' || e.edition_id || ':staff' from old_rows o join public.exam e on e.project_id = o.project_id
      union select distinct 'user:' || o.user_id from old_rows o
    loop
      perform app.signal(t, tg_table_name);
    end loop;
  else
    for t in
      select distinct 'edition:' || e.edition_id || ':staff' from new_rows n join public.exam e on e.project_id = n.project_id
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
