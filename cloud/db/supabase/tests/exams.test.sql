-- Exams: sittings of a project with their own dates, participants and pinned release (docs/exams/plan.md, R1).
-- The negatives come first, as the plan lists them; the positives after them say what the feature is for. This file
-- is the contract the project storage change keeps green.
--
-- now() is fixed for the transaction, so every exam below is placed relative to it, one project per situation:
--   ex-run    running, armed on v1, v2 published after arming; carol removed from it
--   ex-late   alice's close has passed, bob has thirty minutes of extra time and is still in
--   ex-up     armed, starts in two hours
--   ex-wait   started ten minutes ago, not armed
--   ex-far    starts in three days
--   ex-norel  no release at all
begin;
select plan(97);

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
-- Exam-only projects: no window of their own, so students see them only through an exam.
insert into public.project (edition_id, slug, title, kind)
select tests.edition('T-EXAM', '2026'), s, s, 'rust-cargo'
from unnest(array['ex-run', 'ex-late', 'ex-up', 'ex-wait', 'ex-far', 'ex-norel']) s;
select app.publish_release(p, null, 'v1', null, 'starters/' || s || '-v1', 1, decode(repeat('aa', 32), 'hex'), 'teacher/' || s || '-v1', 1, decode(repeat('bb', 32), 'hex'))
from unnest(array['ex-run', 'ex-late', 'ex-up', 'ex-wait', 'ex-far']) s, tests.project(s) p;

-- Exam ids by title, for every role: a temporary lookup that sees through RLS (made by the test's own role, so that
-- security definer means it).
select tests.clear_auth();
-- By the title's first part, so that an exam renamed "Run, delayed" is still 'Run'.
create function pg_temp.exam(t text) returns uuid language sql stable security definer as $$
  select exam_id from public.exam where split_part(title, ',', 1) = t
$$;
create function pg_temp.release(k text) returns uuid language sql stable security definer as $$
  select release_id from public.project_release where starter_key = k
$$;
create function pg_temp.submit(slug text, key text, sent_exam uuid default null, how app.submission_trigger default 'manual')
returns void language sql as $$
  insert into public.submission (edition_id, project_id, object_key, byte_size, sha256, exam_id, trigger)
  values (tests.edition('T-EXAM', '2026'), tests.project(slug), key, 1, decode(repeat('cc', 32), 'hex'), sent_exam, how)
$$;

select tests.authenticate(tests.uid('ta@example.com'));
select app.create_exam(tests.project('ex-run'), 'Run', now() - interval '1 hour', now() + interval '1 hour');
select app.create_exam(tests.project('ex-late'), 'Late', now() - interval '2 hours', now() - interval '20 minutes', now() - interval '10 minutes');
select app.create_exam(tests.project('ex-up'), 'Up', now() + interval '2 hours', now() + interval '3 hours');
select app.create_exam(tests.project('ex-wait'), 'Wait', now() - interval '10 minutes', now() + interval '2 hours');
select app.create_exam(tests.project('ex-far'), 'Far', now() + interval '3 days', now() + interval '3 days 2 hours');
select app.create_exam(tests.project('ex-norel'), 'No release', now() + interval '2 days', now() + interval '2 days 2 hours');
select app.remove_participant(pg_temp.exam('Run'), tests.uid('carol@example.com'));
select app.set_participant(pg_temp.exam('Late'), tests.uid('bob@example.com'), interval '30 minutes');
select app.arm_exam(pg_temp.exam(t)) from unnest(array['Run', 'Late', 'Up']) t;
select app.publish_release(tests.project('ex-run'), null, 'v2', null, 'starters/ex-run-v2', 1, decode(repeat('aa', 32), 'hex'), 'teacher/ex-run-v2', 1, decode(repeat('bb', 32), 'hex'));


-- ── Negatives ────────────────────────────────────────────────────────────────────────────────────────────────────

-- A non-participant cannot see the exam or download its starter.
select tests.authenticate(tests.uid('carol@example.com'));
select is_empty($$ select 1 from app.my_exams() where title = 'Run' $$, 'a student removed from an exam does not see it among their exams');
select is_empty($$ select 1 from app.exam_settings_for(pg_temp.exam('Run')) $$, 'nor gets its settings');
select is_empty($$ select 1 from public.project where slug = 'ex-run' $$, 'nor sees the exam-only project it is a sitting of');
select is(app.current_starter(tests.project('ex-run')), null, 'nor downloads its starter');
select is(app.current_release(tests.project('ex-run')), null, 'nor learns which release it pinned');
select ok(not app.can_submit(tests.project('ex-run')), 'nor may submit to it');
select throws_ok($$ select pg_temp.submit('ex-run', 'submissions/carol-run') $$, '42501', null, 'and a submission from them is refused');
select tests.authenticate(tests.uid('outsider@example.com'));
select is_empty($$ select 1 from app.exam_settings_for(pg_temp.exam('Run')) $$, 'somebody outside the edition gets no settings either');
select is(app.current_starter(tests.project('ex-run')), null, 'nor a starter');

-- A participant cannot download before their start, nor before the exam is armed.
select tests.authenticate(tests.uid('alice@example.com'));
select is(app.current_starter(tests.project('ex-up')), null, 'a participant cannot download an armed exam before its start');
select ok(not app.can_submit(tests.project('ex-up')), 'nor submit to it');
select is_empty($$ select 1 from public.project where slug = 'ex-up' $$, 'nor see its project yet');
select is(app.current_starter(tests.project('ex-wait')), null, 'a participant cannot download an exam that has started but is not armed');
select ok(not app.can_submit(tests.project('ex-wait')), 'nor submit to it');
select is(app.release_starter(pg_temp.release('starters/ex-wait-v1')), null, 'not even by naming the release');

-- A student cannot read another student's extra time, nor the exam row.
select is_empty($$ select 1 from app.exam_window_for(pg_temp.exam('Late'), tests.uid('bob@example.com')) $$,
  'a student cannot read a classmate''s times, which would tell their extra time');
select is_empty($$ select 1 from public.exam_participant $$, 'nor any participant row, their own included');
select is_empty($$ select 1 from public.exam $$, 'nor any exam row, with its settings and collector references');
select throws_ok($$ select app.exam_overlaps(pg_temp.exam('Run'), tests.uid('bob@example.com')) $$, '42501', null,
  'nor ask the overlap check, which reads everybody''s times');

-- A participant submitting after their own close is refused, while a classmate with extra time is accepted.
select ok(not app.can_submit(tests.project('ex-late')), 'a participant whose close has passed may no longer submit');
select throws_ok($$ select pg_temp.submit('ex-late', 'submissions/alice-late') $$, '42501', null, 'and their submission is refused');
select tests.authenticate(tests.uid('bob@example.com'));
select ok(app.can_submit(tests.project('ex-late')), 'a classmate with extra time still may');
select lives_ok($$ select pg_temp.submit('ex-late', 'submissions/bob-late') $$, 'and their submission is accepted');

-- During an exam the starter is the pinned release, even after a newer one is published.
select tests.authenticate(tests.uid('alice@example.com'));
select is(app.current_starter(tests.project('ex-run')), 'starters/ex-run-v1', 'during the exam a participant downloads the release pinned at arming, not the newer one');
select is(app.current_release(tests.project('ex-run')), pg_temp.release('starters/ex-run-v1'), 'and is not offered the newer release as an update');
select is(app.release_starter(pg_temp.release('starters/ex-run-v2')), null, 'and cannot fetch the newer release by its id');
select is(app.release_starter(pg_temp.release('starters/ex-run-v1')), 'starters/ex-run-v1', 'while the pinned one is theirs by id too');
select tests.authenticate(tests.uid('ta@example.com'));
select is(app.current_starter(tests.project('ex-run')), 'starters/ex-run-v2', 'staff still download the newest');

-- A student cannot be in two overlapping exams of one project.
select app.create_exam(tests.project('ex-up'), 'Up again', now() + interval '2 hours 30 minutes', now() + interval '4 hours');
select is((select count(*) from public.exam_participant where exam_id = pg_temp.exam('Up again')), 0::bigint,
  'a second exam over the first one''s hours leaves out every student already sitting the first');
select throws_ok($$ select app.set_participant(pg_temp.exam('Up again'), tests.uid('alice@example.com')) $$, '23514', null,
  'and a student cannot be added to it');
select app.create_exam(tests.project('ex-up'), 'Up later', now() + interval '5 hours', now() + interval '6 hours');
select is((select count(*) from public.exam_participant where exam_id = pg_temp.exam('Up later')), 3::bigint,
  'a sitting after the first one''s close takes the whole class');
select throws_ok($$ select app.edit_exam(pg_temp.exam('Up later'), 'Up later', now() + interval '150 minutes', now() + interval '6 hours', null, false, true, '{900,300,60}') $$,
  '23514', null, 'nor can moving an exam make it overlap another of a student''s');
select throws_ok($$ select app.set_participant(pg_temp.exam('Up'), tests.uid('bob@example.com'), interval '3 hours') $$, '23514', null,
  'nor can extra time stretch one sitting into the next');

-- An assistant can create, arm and close; a student cannot.
select tests.authenticate(tests.uid('alice@example.com'));
select throws_ok($$ select app.create_exam(tests.project('ex-run'), 'Mine', now(), now() + interval '1 hour') $$, '42501', null, 'a student cannot create an exam');
select throws_ok($$ select app.arm_exam(pg_temp.exam('Wait')) $$, '42501', null, 'nor arm one');
select throws_ok($$ select app.close_exam(pg_temp.exam('Run')) $$, '42501', null, 'nor close one');
select throws_ok($$ select app.edit_exam(pg_temp.exam('Run'), 'Run', now() - interval '1 hour', now() + interval '9 hours', null, false, true, '{}') $$,
  '42501', null, 'nor move its deadline');
select throws_ok($$ select app.set_participant(pg_temp.exam('Run'), tests.uid('alice@example.com'), interval '1 hour') $$, '42501', null,
  'nor give themselves extra time');
select throws_ok($$ select app.remove_participant(pg_temp.exam('Run'), tests.uid('bob@example.com')) $$, '42501', null, 'nor remove a classmate');
select throws_ok($$ select app.delete_exam(pg_temp.exam('Far')) $$, '42501', null, 'nor delete an exam');
select throws_ok($$ insert into public.exam (edition_id, project_id, title, start, deadline, closes_at, created_by)
  values (tests.edition('T-EXAM', '2026'), tests.project('ex-run'), 'Raw', now(), now() + interval '1 hour', now() + interval '1 hour', tests.uid('alice@example.com')) $$,
  '42501', null, 'nor write an exam row directly');
select tests.authenticate(tests.uid('outsider@example.com'));
select throws_ok($$ select app.create_exam(tests.project('ex-run'), 'Theirs', now(), now() + interval '1 hour') $$, '42501', null,
  'somebody outside the edition cannot create one either');
select tests.authenticate(tests.uid('ta@example.com'));
select throws_ok($$ update public.exam set deadline = deadline + interval '1 day' $$, '42501', null,
  'and staff too change an exam only through the functions, which leave an audit row');
select throws_ok($$ delete from public.exam_participant $$, '42501', null, 'participants included');
select throws_ok($$ select app.arm_exam(pg_temp.exam('No release')) $$, '23514', null, 'an exam cannot be armed before its project has a release');
select throws_ok($$ select app.set_participant(pg_temp.exam('Far'), tests.uid('ta@example.com')) $$, '23514', null, 'only a student of the edition can be a participant');
select throws_ok($$ select app.set_participant(pg_temp.exam('Far'), tests.uid('alice@example.com'), interval '-5 minutes') $$, '23514', null, 'extra time is never negative');
select throws_ok($$ select app.create_exam(tests.project('ex-far'), 'Backwards', now() + interval '1 hour', now()) $$, '23514', null, 'a deadline comes after the start');
select throws_ok($$ select app.delete_exam(pg_temp.exam('Run')) $$, '23514', null, 'an armed exam is never deleted, only closed');
select throws_ok($$ select app.edit_exam(pg_temp.exam('Run'), 'Run', now() - interval '1 hour', now() + interval '1 hour', null, true, true, '{900,300,60}') $$,
  '23514', null, 'telemetry cannot be switched on once the exam is armed');

-- A submission's exam is the server's to say.
select tests.authenticate(tests.uid('alice@example.com'));
select pg_temp.submit('ex-run', 'submissions/alice-run', pg_temp.exam('Late'), 'auto');
select tests.clear_auth();
select is((select exam_id from public.submission where object_key = 'submissions/alice-run'), pg_temp.exam('Run'),
  'a submission naming another exam is stamped with the one running for its author');


-- ── Positives ────────────────────────────────────────────────────────────────────────────────────────────────────

-- Creating fills the exam with the edition's students.
select results_eq($$ select u.github_login from public.exam_participant p join public.app_user u using (user_id) where p.exam_id = pg_temp.exam('Far') order by 1 $$,
  $$ values ('alice'), ('bob'), ('carol') $$, 'a new exam takes every student of the edition who has an account, and no staff');
select is((select closes_at - deadline from public.exam where title = 'Far'), interval '5 minutes', 'an exam closes five minutes after its deadline unless told otherwise');
select is((select count(*) from public.audit_log where actor = tests.uid('ta@example.com') and action in ('create_exam', 'arm_exam', 'set_participant', 'remove_participant')),
  13::bigint, 'and every exam write by staff leaves an audit row');

-- Staff read their exams and participants.
select tests.authenticate(tests.uid('ta@example.com'));
select is((select count(*) from public.exam where edition_id = tests.edition('T-EXAM', '2026')), 8::bigint, 'an assistant reads every exam of the edition');
select is((select extra_time from public.exam_participant where exam_id = pg_temp.exam('Late') and user_id = tests.uid('bob@example.com')), interval '30 minutes',
  'and each participant''s extra time');
select is((select deadline from app.exam_window_for(pg_temp.exam('Late'), tests.uid('bob@example.com'))), now() + interval '10 minutes',
  'and each participant''s own deadline, extra time included');
select tests.authenticate(tests.uid('outsider@example.com'));
select is_empty($$ select 1 from public.exam $$, 'staff of nothing read nothing');

-- Arming pins the newest release, once.
select tests.authenticate(tests.uid('ta@example.com'));
select is(app.arm_exam(pg_temp.exam('Run')), pg_temp.release('starters/ex-run-v1'), 'arming an armed exam again changes nothing and returns the release it pinned');
select tests.clear_auth();
select is((select count(*) from public.audit_log where action = 'arm_exam' and subject->>'exam_id' = pg_temp.exam('Run')::text), 1::bigint, 'and writes nothing more');

-- What a participant sees.
select tests.authenticate(tests.uid('alice@example.com'));
select results_eq($$ select title, armed, running from app.my_exams() order by start $$,
  $$ values ('Run', true, true), ('Wait', false, false), ('Up', true, false), ('Up later', false, false) $$,
  'a student lists the exams they sit that run now or start within a day: not Late, closed for them, nor Far, three days off');
select tests.authenticate(tests.uid('bob@example.com'));
select results_eq($$ select title from app.my_exams() where title = 'Late' $$, $$ values ('Late') $$, 'a classmate with extra time still has Late running');
select tests.authenticate(tests.uid('alice@example.com'));
select is((select count(*) from app.my_exams() where title = 'Wait' and start <= now() and not armed), 1::bigint,
  'an exam past its start but not armed is listed as waiting for the teacher');
select isnt_empty($$ select 1 from public.project where slug = 'ex-run' $$, 'a participant sees the exam-only project while the exam runs');
select is(app.deadline_of(tests.project('ex-run')), now() + interval '1 hour', 'and its deadline is the exam''s');
select ok(app.can_submit(tests.project('ex-run')), 'and may submit to it');
select lives_ok($$ select pg_temp.submit('ex-run', 'submissions/alice-run-2', null, 'auto') $$, 'an automatic submission at the deadline is accepted');
select tests.clear_auth();
select results_eq($$ select exam_id, trigger::text from public.submission where object_key = 'submissions/alice-run-2' $$,
  $$ select pg_temp.exam('Run'), 'auto' $$, 'and carries the exam and how it was made');
select is((select exam_id from public.submission where object_key = 'submissions/bob-late'), pg_temp.exam('Late'), 'a submission in extra time carries its exam too');
select is((select trigger::text from public.submission where object_key = 'submissions/bob-late'), 'manual', 'and is manual when the client says nothing');

-- Refusals say which exam, and when.
select tests.authenticate(tests.uid('alice@example.com'));
select results_eq($$ select reason, at from app.submit_refusal(tests.project('ex-late')) $$, $$ values ('closed', now() - interval '10 minutes') $$,
  'a refused submission after the exam says it closed, at the student''s own close');
select results_eq($$ select reason, at from app.submit_refusal(tests.project('ex-up')) $$, $$ values ('not_open', now() + interval '2 hours') $$,
  'and before the exam says when it opens');
select is_empty($$ select 1 from app.submit_refusal(tests.project('ex-run')) $$, 'and during the exam there is nothing to refuse');

-- Settings: own times, and a revision that moves when they change.
select results_eq($$ select title, start, deadline, closes_at, auto_submit, warn_before, telemetry, websocket_url, armed from app.exam_settings_for(pg_temp.exam('Run')) $$,
  $$ select 'Run', now() - interval '1 hour', now() + interval '1 hour', now() + interval '65 minutes', true, '{900,300,60}'::bigint[], false, null::text, true $$,
  'a participant''s settings carry their own times and the exam''s settings, with no telemetry endpoint');
create temporary table seen (revision bigint);
grant insert, select on seen to authenticated;
insert into seen select revision from app.exam_settings_for(pg_temp.exam('Run'));
select tests.authenticate(tests.uid('ta@example.com'));
select app.set_participant(pg_temp.exam('Run'), tests.uid('alice@example.com'), interval '20 minutes');
select tests.authenticate(tests.uid('alice@example.com'));
select ok((select revision from app.exam_settings_for(pg_temp.exam('Run'))) > (select max(revision) from seen), 'extra time given during the exam bumps the student''s revision');
select is((select deadline from app.exam_settings_for(pg_temp.exam('Run'))), now() + interval '80 minutes', 'and moves their deadline');
select is((select deadline from app.exam_window_for(pg_temp.exam('Run'), tests.uid('alice@example.com'))), now() + interval '80 minutes', 'which they read as their own window');
insert into seen select revision from app.exam_settings_for(pg_temp.exam('Run'));
select tests.authenticate(tests.uid('bob@example.com'));
create temporary table bob_seen as select revision from app.exam_settings_for(pg_temp.exam('Run'));
select tests.authenticate(tests.uid('ta@example.com'));
select app.edit_exam(pg_temp.exam('Run'), 'Run, delayed', now() - interval '1 hour', now() + interval '90 minutes', null, false, true, '{600}');
select tests.authenticate(tests.uid('bob@example.com'));
select ok((select revision from app.exam_settings_for(pg_temp.exam('Run'))) > (select revision from bob_seen), 'a delay bumps every participant''s revision');
select results_eq($$ select title, deadline, warn_before from app.exam_settings_for(pg_temp.exam('Run')) $$,
  $$ select 'Run, delayed', now() + interval '90 minutes', '{600}'::bigint[] $$, 'and reaches their settings');

-- Realtime: staff and the participants hear an exam change, and nobody else.
select tests.clear_auth();
delete from realtime.messages;
select tests.authenticate(tests.uid('ta@example.com'));
select app.set_participant(pg_temp.exam('Run'), tests.uid('bob@example.com'), interval '10 minutes');
select tests.clear_auth();
select ok((select count(*) from realtime.messages where topic = 'edition:' || tests.edition('T-EXAM', '2026') || ':staff') > 0, 'staff hear a participant''s extra time change');
select ok((select count(*) from realtime.messages where topic = 'user:' || tests.uid('bob@example.com') and payload->>'table' = 'exam_participant') > 0,
  'and so does that participant');
select is((select count(*) from realtime.messages where topic = 'user:' || tests.uid('carol@example.com')), 0::bigint, 'a student not in the exam hears nothing');
select is((select count(*) from realtime.messages where topic = 'edition:' || tests.edition('T-EXAM', '2026')), 0::bigint, 'nor does the edition''s student topic');
select is((select count(*) from realtime.messages where payload - 'id' <> jsonb_build_object('table', payload->>'table')), 0::bigint, 'and no message carries more than a table''s name');

-- Closing ends the exam for everybody.
select tests.authenticate(tests.uid('ta@example.com'));
select app.close_exam(pg_temp.exam('Run'));
select throws_ok($$ select app.edit_exam(pg_temp.exam('Run'), 'Run', now() - interval '1 hour', now() + interval '9 hours', null, false, true, '{}') $$,
  '23514', null, 'a closed exam can no longer be changed');
select tests.authenticate(tests.uid('alice@example.com'));
select is(app.current_starter(tests.project('ex-run')), null, 'after closing, a participant downloads nothing');
select ok(not app.can_submit(tests.project('ex-run')), 'and may no longer submit');
select is((select closes_at from app.exam_settings_for(pg_temp.exam('Run'))), now(), 'and their settings close at the moment staff closed it');

-- Archiving: refused while an exam is armed and not closed; afterwards, the exams count for nobody.
select tests.authenticate(tests.uid('ta@example.com'));
select throws_ok($$ select app.archive_project(tests.project('ex-late'), true) $$, '23514', null, 'a project cannot be archived while an exam of it is armed and not closed');
select lives_ok($$ select app.archive_project(tests.project('ex-run'), true) $$, 'once its exams are closed it can');
select lives_ok($$ select app.archive_project(tests.project('ex-far'), true) $$, 'and so can one whose exam was never armed');
select app.archive_project(tests.project('ex-wait'), true);
select throws_ok($$ select app.arm_exam(pg_temp.exam('Far')) $$, '23514', null, 'whose exam then cannot be armed');
select throws_ok($$ select app.create_exam(tests.project('ex-far'), 'Far again', now() + interval '4 days', now() + interval '5 days') $$, '23514', null,
  'nor can an archived project get a new exam');
select tests.authenticate(tests.uid('alice@example.com'));
select is_empty($$ select 1 from app.my_exams() where title = 'Wait' $$, 'a participant no longer sees an exam of an archived project');

-- Deleting an archived project for good takes its exams and their submissions with it.
select tests.authenticate(tests.uid('teacher@example.com'));
select results_eq($$ select k from app.delete_project(tests.project('ex-run')) k where k like 'submissions/%' order by 1 $$,
  $$ values ('submissions/alice-run'), ('submissions/alice-run-2') $$, 'an owner deletes an archived project with its exam and the exam''s submissions');
select tests.clear_auth();
select is_empty($$ select 1 from public.exam where title like 'Run%' $$, 'and the exam is gone with it');

-- An exam never armed can be deleted.
select tests.authenticate(tests.uid('ta@example.com'));
select lives_ok($$ select app.delete_exam(pg_temp.exam('Up later')) $$, 'staff delete an exam that was never armed');

select * from finish();
rollback;
