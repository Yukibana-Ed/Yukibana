-- Exams: a project sat as an exam, at most one per project, whose dates are the project's window (docs/exams/plan.md,
-- R1, R3b, R7). The negatives come first; the positives after them say what the feature is for. This file is the
-- contract the project storage change keeps green.
--
-- now() is fixed for the transaction, so every exam below is placed relative to it, one project per situation:
--   ex-run    running, marked ready on v1, v2 published after it was marked ready; carol removed from it
--   ex-late   alice's close has passed, bob has thirty minutes of extra time and is still in
--   ex-up     ready, starts in two hours
--   ex-wait   started ten minutes ago, not ready
--   ex-far    starts in three days
--   ex-norel  no release at all
--   ex-shift  running on the project's window; bob's start is shifted two hours later, carol's one hour earlier
--   plain     an ordinary project whose window is open: no exam, as before
begin;
select plan(120);

select tests.create_user('teacher@example.com', 'Teacher', 'teacher');
update public.app_user set role = 'teacher' where user_id = tests.uid('teacher@example.com');
select tests.create_user('ta@example.com', 'Assistant', 'ta');
select tests.create_user('alice@example.com', 'Alice', 'alice');
select tests.create_user('bob@example.com', 'Bob', 'bob');
select tests.create_user('carol@example.com', 'Carol', 'carol');
select tests.create_user('outsider@example.com', 'Outsider', 'outsider');

select tests.authenticate(tests.uid('teacher@example.com'));
select app.create_course('T-EXAM', 'Exams', '2026');
select app.enrol(tests.edition('T-EXAM', '2026'), 'ta@example.com', 'assistant');
select app.enrol(tests.edition('T-EXAM', '2026'), 'alice@example.com');
select app.enrol(tests.edition('T-EXAM', '2026'), 'bob@example.com');
select app.enrol(tests.edition('T-EXAM', '2026'), 'carol@example.com');
-- Somebody enrolled who never logged in: no account, so no participant.
select app.enrol(tests.edition('T-EXAM', '2026'), 'pending@example.com');
insert into public.project (edition_id, slug, title, kind)
select tests.edition('T-EXAM', '2026'), s, initcap(replace(s, 'ex-', '')), 'rust-cargo'
from unnest(array['ex-run', 'ex-late', 'ex-up', 'ex-wait', 'ex-far', 'ex-norel', 'ex-shift', 'plain']) s;
select app.publish_release(p, null, 'v1', null, 'starters/' || s || '-v1', 1, decode(repeat('aa', 32), 'hex'), 'teacher/' || s || '-v1', 1, decode(repeat('bb', 32), 'hex'))
from unnest(array['ex-run', 'ex-late', 'ex-up', 'ex-wait', 'ex-far', 'ex-shift', 'plain']) s, tests.project(s) p;
update public.project set available_after = now() - interval '1 hour', deadline = now() + interval '1 hour' where slug = 'plain';

select tests.clear_auth();
create function pg_temp.release(k text) returns uuid language sql stable security definer as $$
  select release_id from public.project_release where starter_key = k
$$;
create function pg_temp.revision(slug text, who text) returns bigint language sql stable security definer as $$
  select revision from public.exam_participant where project_id = tests.project(slug) and user_id = tests.uid(who)
$$;
create function pg_temp.submit(slug text, key text, how app.submission_trigger default 'manual')
returns void language sql as $$
  insert into public.submission (edition_id, project_id, object_key, byte_size, sha256, trigger)
  values (tests.edition('T-EXAM', '2026'), tests.project(slug), key, 1, decode(repeat('cc', 32), 'hex'), how)
$$;

select tests.authenticate(tests.uid('ta@example.com'));
select app.create_exam(tests.project('ex-run'), now() - interval '1 hour', now() + interval '1 hour');
select app.create_exam(tests.project('ex-late'), now() - interval '2 hours', now() - interval '20 minutes', now() - interval '10 minutes');
select app.create_exam(tests.project('ex-up'), now() + interval '2 hours', now() + interval '3 hours');
select app.create_exam(tests.project('ex-wait'), now() - interval '10 minutes', now() + interval '2 hours');
select app.create_exam(tests.project('ex-far'), now() + interval '3 days', now() + interval '3 days 2 hours');
select app.create_exam(tests.project('ex-norel'), now() + interval '2 days', now() + interval '2 days 2 hours');
select app.create_exam(tests.project('ex-shift'), now() - interval '1 hour', now() + interval '30 minutes');
select app.remove_participant(tests.project('ex-run'), tests.uid('carol@example.com'));
select app.set_participant(tests.project('ex-late'), tests.uid('bob@example.com'), interval '30 minutes');
select app.set_participant(tests.project('ex-shift'), tests.uid('bob@example.com'), interval '0', interval '2 hours');
select app.set_participant(tests.project('ex-shift'), tests.uid('carol@example.com'), interval '0', interval '-1 hour');
select app.mark_exam_ready(tests.project(s)) from unnest(array['ex-run', 'ex-late', 'ex-up', 'ex-shift']) s;
select app.publish_release(tests.project('ex-run'), null, 'v2', null, 'starters/ex-run-v2', 1, decode(repeat('aa', 32), 'hex'), 'teacher/ex-run-v2', 1, decode(repeat('bb', 32), 'hex'));


-- ── Negatives ────────────────────────────────────────────────────────────────────────────────────────────────────

-- A project has one exam at most.
select throws_ok($$ select app.create_exam(tests.project('ex-run'), now() + interval '5 hours', now() + interval '6 hours') $$, '23514', null,
  'a second exam on a project is refused');
select throws_ok($$ insert into public.exam (project_id, edition_id, created_by)
  values (tests.project('ex-run'), tests.edition('T-EXAM', '2026'), tests.uid('ta@example.com')) $$,
  '42501', null, 'and cannot be written directly either');

-- A student who is not a participant cannot see an exam project while its window is open.
select tests.authenticate(tests.uid('carol@example.com'));
select is_empty($$ select 1 from public.project where slug = 'ex-run' $$, 'a student removed from an exam does not see its project, though its window is open');
select is_empty($$ select 1 from app.my_exams() where project_id = tests.project('ex-run') $$, 'nor finds it among their exams');
select is_empty($$ select 1 from app.exam_settings_for(tests.project('ex-run')) $$, 'nor gets its settings');
select is(app.current_starter(tests.project('ex-run')), null, 'nor downloads its starter');
select is(app.current_release(tests.project('ex-run')), null, 'nor learns which release it pinned');
select is(app.release_starter(pg_temp.release('starters/ex-run-v1')), null, 'not even by naming the release');
select is(app.deadline_of(tests.project('ex-run')), null, 'nor learns its deadline');
select ok(not app.can_submit(tests.project('ex-run')), 'nor may submit to it');
select throws_ok($$ select pg_temp.submit('ex-run', 'submissions/carol-run') $$, '42501', null, 'and a submission from them is refused');
select results_eq($$ select reason, at from app.submit_refusal(tests.project('ex-run')) $$, $$ values ('not_open', null::timestamptz) $$,
  'which is told as a project not open, with no date, never as the project''s window');
select tests.authenticate(tests.uid('outsider@example.com'));
select is_empty($$ select 1 from app.exam_settings_for(tests.project('ex-run')) $$, 'somebody outside the edition gets no settings either');
select is(app.current_starter(tests.project('ex-run')), null, 'nor a starter');
select ok(not app.has_exam(tests.project('ex-run')), 'nor learns that the project is an exam');

-- A participant cannot see an exam project before it is ready, even inside its window.
select tests.authenticate(tests.uid('alice@example.com'));
select is_empty($$ select 1 from public.project where slug = 'ex-wait' $$, 'a participant does not see an exam project whose window is open but which is not ready');
select is(app.current_starter(tests.project('ex-wait')), null, 'nor downloads it');
select ok(not app.can_submit(tests.project('ex-wait')), 'nor submits to it');
select is(app.release_starter(pg_temp.release('starters/ex-wait-v1')), null, 'not even by naming the release');
select results_eq($$ select reason, at from app.submit_refusal(tests.project('ex-wait')) $$, $$ values ('not_open', now() - interval '10 minutes') $$,
  'and is told it is not open yet, from their start');
select is(app.current_starter(tests.project('ex-up')), null, 'a participant cannot download a ready exam before its start');
select is_empty($$ select 1 from public.project where slug = 'ex-up' $$, 'nor see its project yet');

-- No student downloads or submits outside their own exam window, even inside the project's window.
select tests.authenticate(tests.uid('bob@example.com'));
select is_empty($$ select 1 from public.project where slug = 'ex-shift' $$, 'a student whose start is shifted later does not see the project while the window is open');
select is(app.current_starter(tests.project('ex-shift')), null, 'nor downloads it before their own start');
select ok(not app.can_submit(tests.project('ex-shift')), 'nor submits');
select throws_ok($$ select pg_temp.submit('ex-shift', 'submissions/bob-shift') $$, '42501', null, 'and their submission is refused');
select results_eq($$ select reason, at from app.submit_refusal(tests.project('ex-shift')) $$, $$ values ('not_open', now() + interval '1 hour') $$,
  'with their own start as the date');
select tests.authenticate(tests.uid('carol@example.com'));
select is(app.current_starter(tests.project('ex-shift')), null, 'a student whose start is shifted earlier downloads nothing once their own close has passed');
select ok(not app.can_submit(tests.project('ex-shift')), 'nor submits, though the project''s window is still open');
select results_eq($$ select reason, at from app.submit_refusal(tests.project('ex-shift')) $$, $$ values ('closed', now() - interval '25 minutes') $$,
  'and is told it closed at their own close');
select tests.authenticate(tests.uid('alice@example.com'));
select ok(not app.can_submit(tests.project('ex-late')), 'a participant whose close has passed may no longer submit');
select throws_ok($$ select pg_temp.submit('ex-late', 'submissions/alice-late') $$, '42501', null, 'and their submission is refused');

-- A student reads no exam row, nobody's participant row and nobody else's times.
select is_empty($$ select 1 from app.exam_window_for(tests.project('ex-late'), tests.uid('bob@example.com')) $$,
  'a student cannot read a classmate''s times, which would tell their extra time');
select is_empty($$ select 1 from app.exam_window_for(tests.project('ex-shift'), tests.uid('bob@example.com')) $$, 'nor their start shift');
select is_empty($$ select 1 from public.exam_participant $$, 'nor any participant row, their own included');
select is_empty($$ select 1 from public.exam $$, 'nor any exam row, with its settings and collector references');

-- The dates of an exam project obey the exam, whichever way they are changed.
select tests.authenticate(tests.uid('ta@example.com'));
select throws_ok($$ update public.project set closes_at = null where slug = 'ex-far' $$, '23514', null,
  'an exam project''s close cannot be emptied from the project''s settings');
select throws_ok($$ update public.project set available_after = null where slug = 'ex-far' $$, '23514', null, 'nor its start');
select throws_ok($$ update public.project set closes_at = deadline - interval '1 minute' where slug = 'ex-far' $$, '23514', null,
  'nor its close put before its deadline');
select throws_ok($$ select app.edit_exam(tests.project('ex-far'), now() + interval '3 days', now() + interval '2 days', null, false, true, '{}') $$, '23514', null,
  'nor its deadline before its start through the exam');

-- Staff manage exams; a student cannot.
select tests.authenticate(tests.uid('alice@example.com'));
select throws_ok($$ select app.create_exam(tests.project('plain'), now(), now() + interval '1 hour') $$, '42501', null, 'a student cannot make a project an exam');
select throws_ok($$ select app.mark_exam_ready(tests.project('ex-wait')) $$, '42501', null, 'nor mark one ready');
select throws_ok($$ select app.close_exam(tests.project('ex-run')) $$, '42501', null, 'nor close one');
select throws_ok($$ select app.edit_exam(tests.project('ex-run'), now() - interval '1 hour', now() + interval '9 hours', null, false, true, '{}') $$,
  '42501', null, 'nor move its deadline');
update public.project set deadline = now() + interval '9 hours', closes_at = now() + interval '10 hours' where slug = 'ex-run';
select is((select count(*) from public.project where slug = 'ex-run' and deadline > now() + interval '2 hours'), 0::bigint, 'nor does so through the project');
select throws_ok($$ select app.set_participant(tests.project('ex-run'), tests.uid('alice@example.com'), interval '1 hour') $$, '42501', null,
  'nor give themselves extra time');
select throws_ok($$ select app.remove_participant(tests.project('ex-run'), tests.uid('bob@example.com')) $$, '42501', null, 'nor remove a classmate');
select throws_ok($$ select app.delete_exam(tests.project('ex-far')) $$, '42501', null, 'nor delete an exam');
select tests.authenticate(tests.uid('outsider@example.com'));
select throws_ok($$ select app.create_exam(tests.project('plain'), now(), now() + interval '1 hour') $$, '42501', null,
  'somebody outside the edition cannot make one either');
select tests.authenticate(tests.uid('ta@example.com'));
select throws_ok($$ update public.exam set auto_submit = false $$, '42501', null,
  'staff too change an exam only through the functions, which leave an audit row');
select throws_ok($$ delete from public.exam_participant $$, '42501', null, 'participants included');
select throws_ok($$ select app.edit_exam(tests.project('plain'), now(), now() + interval '1 hour', null, false, true, '{}') $$, '42501', null,
  'a project without an exam has no exam to edit');
select throws_ok($$ select app.mark_exam_ready(tests.project('ex-norel')) $$, '23514', null, 'an exam cannot be marked ready before its project has a release');
select throws_ok($$ select app.set_participant(tests.project('ex-far'), tests.uid('ta@example.com')) $$, '23514', null, 'only a student of the edition can be a participant');
select throws_ok($$ select app.set_participant(tests.project('ex-far'), tests.uid('alice@example.com'), interval '-5 minutes') $$, '23514', null, 'extra time is never negative');
select throws_ok($$ select app.create_exam(tests.project('plain'), now() + interval '1 hour', now()) $$, '23514', null, 'a deadline comes after the start');
select throws_ok($$ select app.create_exam(tests.project('plain'), null, now()) $$, '23514', null, 'and an exam has a start');
select throws_ok($$ select app.delete_exam(tests.project('ex-run')) $$, '23514', null, 'a ready exam is never deleted, only closed');
select throws_ok($$ select app.edit_exam(tests.project('ex-run'), now() - interval '1 hour', now() + interval '1 hour', null, true, true, '{900,300,60}') $$,
  '23514', null, 'telemetry cannot be switched on once the exam is ready');


-- ── Positives ────────────────────────────────────────────────────────────────────────────────────────────────────

-- Making an exam: the dates go into the project's window, every student with an account takes part.
select tests.clear_auth();
select results_eq($$ select u.github_login from public.exam_participant p join public.app_user u using (user_id) where p.project_id = tests.project('ex-far') order by 1 $$,
  $$ values ('alice'), ('bob'), ('carol') $$, 'a new exam takes every student of the edition who has an account, and no staff');
select results_eq($$ select available_after, deadline, closes_at from public.project where slug = 'ex-far' $$,
  $$ select now() + interval '3 days', now() + interval '3 days 2 hours', now() + interval '3 days 2 hours 5 minutes' $$,
  'its dates are the project''s window, closing five minutes after the deadline unless told otherwise');
select is((select count(*) from public.audit_log where actor = tests.uid('ta@example.com') and action in ('create_exam', 'mark_exam_ready', 'set_participant', 'remove_participant')),
  15::bigint, 'and every exam write by staff leaves an audit row');
select tests.authenticate(tests.uid('ta@example.com'));

-- Staff read their exams and participants.
select is((select count(*) from public.exam where edition_id = tests.edition('T-EXAM', '2026')), 7::bigint, 'an assistant reads every exam of the edition');
select is((select extra_time from public.exam_participant where project_id = tests.project('ex-late') and user_id = tests.uid('bob@example.com')), interval '30 minutes',
  'and each participant''s extra time');
select is((select deadline from app.exam_window_for(tests.project('ex-late'), tests.uid('bob@example.com'))), now() + interval '10 minutes',
  'and each participant''s own deadline, extra time included');
select results_eq($$ select start, deadline, closes_at from app.exam_window_for(tests.project('ex-shift'), tests.uid('bob@example.com')) $$,
  $$ select now() + interval '1 hour', now() + interval '2 hours 30 minutes', now() + interval '2 hours 35 minutes' $$,
  'and a shifted student''s whole window, moved by their shift');
select ok(app.has_exam(tests.project('ex-run')) and not app.has_exam(tests.project('plain')), 'staff tell an exam project from an ordinary one');
select tests.authenticate(tests.uid('outsider@example.com'));
select is_empty($$ select 1 from public.exam $$, 'staff of nothing read nothing');

-- Marking it ready pins the newest release, once.
select tests.authenticate(tests.uid('ta@example.com'));
select is(app.mark_exam_ready(tests.project('ex-run')), pg_temp.release('starters/ex-run-v1'), 'marking a ready exam ready again changes nothing and returns the release it pinned');
select tests.clear_auth();
select is((select count(*) from public.audit_log where action = 'mark_exam_ready' and subject->>'project_id' = tests.project('ex-run')::text), 1::bigint, 'and writes nothing more');

-- During an exam a participant gets the pinned release, even after a newer one is published.
select tests.authenticate(tests.uid('alice@example.com'));
select isnt_empty($$ select 1 from public.project where slug = 'ex-run' $$, 'a participant sees the exam project while the exam runs');
select is(app.current_starter(tests.project('ex-run')), 'starters/ex-run-v1', 'and downloads the release pinned when it is marked ready, not the newer one');
select is(app.current_release(tests.project('ex-run')), pg_temp.release('starters/ex-run-v1'), 'and is not offered the newer release as an update');
select is(app.release_starter(pg_temp.release('starters/ex-run-v2')), null, 'and cannot fetch the newer release by its id');
select is(app.release_starter(pg_temp.release('starters/ex-run-v1')), 'starters/ex-run-v1', 'while the pinned one is theirs by id too');
select is(app.current_starter(tests.project('ex-shift')), 'starters/ex-shift-v1', 'a classmate without a shift downloads while the shifted one waits');
select tests.authenticate(tests.uid('ta@example.com'));
select is(app.current_starter(tests.project('ex-run')), 'starters/ex-run-v2', 'staff still download the newest');

-- A project without an exam is as before.
select tests.authenticate(tests.uid('carol@example.com'));
select isnt_empty($$ select 1 from public.project where slug = 'plain' $$, 'every student sees an ordinary project while its window is open');
select is(app.current_starter(tests.project('plain')), 'starters/plain-v1', 'and downloads its newest release');

-- What a participant sees.
select tests.authenticate(tests.uid('alice@example.com'));
select results_eq($$ select title, ready, running from app.my_exams() order by start, title $$,
  $$ values ('Run', true, true), ('Shift', true, true), ('Wait', false, false), ('Up', true, false) $$,
  'a student lists the exams they sit that run now or start within a day, titled as their projects: not Late, closed for them, nor Far, three days off');
select tests.authenticate(tests.uid('bob@example.com'));
select results_eq($$ select title from app.my_exams() where title = 'Late' $$, $$ values ('Late') $$, 'a classmate with extra time still has Late running');
select ok(app.can_submit(tests.project('ex-late')), 'and may still submit to it');
select lives_ok($$ select pg_temp.submit('ex-late', 'submissions/bob-late') $$, 'and their submission is accepted');
select tests.authenticate(tests.uid('alice@example.com'));
select is((select count(*) from app.my_exams() where title = 'Wait' and start <= now() and not ready), 1::bigint,
  'an exam past its start but not ready is listed as waiting for the teacher');
select is(app.deadline_of(tests.project('ex-run')), now() + interval '1 hour', 'a participant''s deadline is the project''s');
select ok(app.can_submit(tests.project('ex-run')), 'and they may submit to it');
select lives_ok($$ select pg_temp.submit('ex-run', 'submissions/alice-run', 'auto') $$, 'an automatic submission at the deadline is accepted');
select tests.clear_auth();
select is((select trigger::text from public.submission where object_key = 'submissions/alice-run'), 'auto', 'and says how it was made');
select is((select trigger::text from public.submission where object_key = 'submissions/bob-late'), 'manual', 'which is manual when the client says nothing');
select tests.authenticate(tests.uid('alice@example.com'));
select is_empty($$ select 1 from app.submit_refusal(tests.project('ex-run')) $$, 'during the exam there is nothing to refuse');

-- Settings: own times, and a revision that moves when they change, whichever way.
select results_eq($$ select project_id, title, start, deadline, closes_at, auto_submit, warn_before, telemetry, websocket_url, ready from app.exam_settings_for(tests.project('ex-run')) $$,
  $$ select tests.project('ex-run'), 'Run', now() - interval '1 hour', now() + interval '1 hour', now() + interval '65 minutes', true, '{900,300,60}'::bigint[], false, null::text, true $$,
  'a participant''s settings carry the project''s id and title, their own times and the exam''s settings, with no telemetry endpoint');
create temporary table seen as select pg_temp.revision('ex-run', 'alice@example.com') as alice, pg_temp.revision('ex-run', 'bob@example.com') as bob;
select tests.authenticate(tests.uid('ta@example.com'));
select app.set_participant(tests.project('ex-run'), tests.uid('alice@example.com'), interval '20 minutes');
select tests.authenticate(tests.uid('alice@example.com'));
select ok((select revision from app.exam_settings_for(tests.project('ex-run'))) > (select alice from seen), 'extra time given during the exam bumps the student''s revision');
select is((select deadline from app.exam_settings_for(tests.project('ex-run'))), now() + interval '80 minutes', 'and moves their deadline');
select is((select deadline from app.exam_window_for(tests.project('ex-run'), tests.uid('alice@example.com'))), now() + interval '80 minutes', 'which they read as their own window');
select tests.clear_auth();
update seen set alice = pg_temp.revision('ex-run', 'alice@example.com');
select tests.authenticate(tests.uid('ta@example.com'));
update public.project set deadline = now() + interval '90 minutes', closes_at = now() + interval '95 minutes' where slug = 'ex-run';
select tests.clear_auth();
select ok(pg_temp.revision('ex-run', 'alice@example.com') > (select alice from seen) and pg_temp.revision('ex-run', 'bob@example.com') > (select bob from seen),
  'moving an exam project''s dates from its settings bumps every participant''s revision');
select tests.authenticate(tests.uid('bob@example.com'));
select is((select deadline from app.exam_settings_for(tests.project('ex-run'))), now() + interval '90 minutes', 'and reaches their settings');
select tests.authenticate(tests.uid('ta@example.com'));
select app.edit_exam(tests.project('ex-run'), now() - interval '1 hour', now() + interval '100 minutes', null, false, true, '{600}');
select tests.authenticate(tests.uid('bob@example.com'));
select results_eq($$ select deadline, closes_at, warn_before from app.exam_settings_for(tests.project('ex-run')) $$,
  $$ select now() + interval '100 minutes', now() + interval '105 minutes', '{600}'::bigint[] $$, 'as a delay through the exam does');

-- Realtime: staff and the participants hear an exam change, and nobody else.
select tests.clear_auth();
delete from realtime.messages;
select tests.authenticate(tests.uid('ta@example.com'));
select app.set_participant(tests.project('ex-run'), tests.uid('bob@example.com'), interval '10 minutes');
update public.project set deadline = deadline + interval '1 minute' where slug = 'ex-run';
select tests.clear_auth();
select ok((select count(*) from realtime.messages where topic = 'edition:' || tests.edition('T-EXAM', '2026') || ':staff') > 0, 'staff hear a participant''s extra time change');
select ok((select count(*) from realtime.messages where topic = 'user:' || tests.uid('bob@example.com') and payload->>'table' = 'exam_participant') > 0,
  'and so does that participant');
select ok((select count(*) from realtime.messages where topic = 'user:' || tests.uid('alice@example.com') and payload->>'table' = 'exam') > 0,
  'and every participant hears the exam''s dates move');
select is((select count(*) from realtime.messages where topic = 'user:' || tests.uid('carol@example.com')), 0::bigint, 'a student not in the exam hears nothing');
select is((select count(*) from realtime.messages where topic = 'edition:' || tests.edition('T-EXAM', '2026')), 0::bigint,
  'nor does the edition''s student topic, though the project''s window is open');
select is((select count(*) from realtime.messages where payload - 'id' <> jsonb_build_object('table', payload->>'table')), 0::bigint, 'and no message carries more than a table''s name');

-- Closing ends the exam for everybody, and fixes its dates.
select tests.authenticate(tests.uid('ta@example.com'));
select app.close_exam(tests.project('ex-run'));
select throws_ok($$ select app.edit_exam(tests.project('ex-run'), now() - interval '1 hour', now() + interval '9 hours', null, false, true, '{}') $$,
  '23514', null, 'a closed exam can no longer be changed');
select throws_ok($$ update public.project set deadline = now() + interval '9 hours', closes_at = now() + interval '10 hours' where slug = 'ex-run' $$,
  '23514', null, 'nor can its dates be moved from the project''s settings');
select lives_ok($$ update public.project set title = 'Run (2026)' where slug = 'ex-run' $$, 'while its title still can');
select tests.authenticate(tests.uid('alice@example.com'));
select is(app.current_starter(tests.project('ex-run')), null, 'after closing, a participant downloads nothing');
select is_empty($$ select 1 from public.project where slug = 'ex-run' $$, 'nor sees the project, though its window is open');
select ok(not app.can_submit(tests.project('ex-run')), 'and may no longer submit');
select is((select closes_at from app.exam_settings_for(tests.project('ex-run'))), now(), 'and their settings close at the moment staff closed it');

-- Archiving: refused while the exam is ready and not closed; afterwards, the exam counts for nobody.
select tests.authenticate(tests.uid('ta@example.com'));
select throws_ok($$ select app.archive_project(tests.project('ex-late'), true) $$, '23514', null, 'a project cannot be archived while its exam is ready and not closed');
select lives_ok($$ select app.archive_project(tests.project('ex-run'), true) $$, 'once it is closed it can');
select lives_ok($$ select app.archive_project(tests.project('ex-far'), true) $$, 'and so can one whose exam was never marked ready');
select app.archive_project(tests.project('ex-wait'), true);
select throws_ok($$ select app.mark_exam_ready(tests.project('ex-far')) $$, '23514', null, 'whose exam then cannot be marked ready');
select tests.authenticate(tests.uid('alice@example.com'));
select is_empty($$ select 1 from app.my_exams() where title = 'Wait' $$, 'a participant no longer sees an exam of an archived project');

-- Deleting an archived project for good takes its exam and its submissions with it.
select tests.authenticate(tests.uid('teacher@example.com'));
select results_eq($$ select k from app.delete_project(tests.project('ex-run')) k where k like 'submissions/%' order by 1 $$,
  $$ values ('submissions/alice-run') $$, 'an owner deletes an archived exam project with its submissions');
select tests.clear_auth();
select is_empty($$ select 1 from public.exam e where not exists (select 1 from public.project p where p.project_id = e.project_id) $$, 'and its exam is gone with it');

-- An exam never marked ready can be deleted, which leaves an ordinary project.
select tests.authenticate(tests.uid('ta@example.com'));
select lives_ok($$ select app.delete_exam(tests.project('ex-norel')) $$, 'staff turn a project whose exam was never marked ready back into an ordinary one');
select ok(not app.has_exam(tests.project('ex-norel')), 'which has no exam any more');
select lives_ok($$ update public.project set closes_at = null where slug = 'ex-norel' $$, 'and whose dates are its own again');

select * from finish();
rollback;
