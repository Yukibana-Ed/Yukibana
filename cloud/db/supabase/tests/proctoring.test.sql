-- Proctoring: the exam session the collector makes for an exam with telemetry, stored by staff, read by staff, and
-- reaching a participant only through their own settings (docs/exams/plan.md, R4). Negatives first.
--
--   px-a   ready, telemetry, session sess-a stored; alice and bob sit it
--   px-b   ready, telemetry, session sess-b stored; bob removed from it
--   px-c   telemetry, not ready
--   px-d   ready, no telemetry
begin;
select plan(34);

select tests.create_user('teacher@example.com', 'Teacher', 'teacher');
update public.app_user set role = 'teacher' where user_id = tests.uid('teacher@example.com');
select tests.create_user('ta@example.com', 'Assistant', 'ta');
select tests.create_user('alice@example.com', 'Alice', 'alice');
select tests.create_user('bob@example.com', 'Bob', 'bob');
select tests.create_user('outsider@example.com', 'Outsider', 'outsider');

-- Helpers that see through RLS, made before anybody is signed in so that they run as the owner.
create function pg_temp.revision(slug text) returns bigint language sql stable security definer as $$
  select revision from public.exam where project_id = tests.project(slug)
$$;
create function pg_temp.collector_revision(slug text) returns bigint language sql stable security definer as $$
  select collector_revision from public.exam where project_id = tests.project(slug)
$$;
create function pg_temp.audits(what text, slug text) returns bigint language sql stable security definer as $$
  select count(*) from public.audit_log where action = what and subject->>'project_id' = tests.project(slug)::text
$$;
create function pg_temp.participant_revision(slug text, who text) returns bigint language sql stable security definer as $$
  select revision from public.exam_participant where project_id = tests.project(slug) and user_id = tests.uid(who)
$$;

select tests.authenticate(tests.uid('teacher@example.com'));
select app.create_course('T-PROC', 'Proctoring', '2026');
select app.enrol(tests.edition('T-PROC', '2026'), 'ta@example.com', 'assistant');
select app.enrol(tests.edition('T-PROC', '2026'), 'alice@example.com');
select app.enrol(tests.edition('T-PROC', '2026'), 'bob@example.com');
insert into public.project (edition_id, slug, title, kind)
select tests.edition('T-PROC', '2026'), s, initcap(replace(s, 'px-', '')), 'rust-cargo'
from unnest(array['px-a', 'px-b', 'px-c', 'px-d']) s;
select app.publish_release(p, null, 'v1', null, 'starters/' || s, 1, decode(repeat('aa', 32), 'hex'), 'teacher/' || s, 1, decode(repeat('bb', 32), 'hex'))
from unnest(array['px-a', 'px-b', 'px-c', 'px-d']) s, tests.project(s) p;

select tests.authenticate(tests.uid('ta@example.com'));
select app.create_exam(tests.project(s), now() - interval '1 hour', now() + interval '1 hour', null, s <> 'px-d')
from unnest(array['px-a', 'px-b', 'px-c', 'px-d']) s;
select app.mark_exam_ready(tests.project(s)) from unnest(array['px-a', 'px-b', 'px-d']) s;
select app.remove_participant(tests.project('px-b'), tests.uid('bob@example.com'));
select app.set_exam_session(tests.project('px-a'), 'sess-a', 'wss://collector.example/ws/student/sess-a', 'https://collector.example/sessions/sess-a/', pg_temp.revision('px-a'));
select app.set_exam_session(tests.project('px-b'), 'sess-b', 'wss://collector.example/ws/student/sess-b', 'https://collector.example/sessions/sess-b/', pg_temp.revision('px-b'));

-- Negatives: a student stores nothing, reads no session reference, and opens no dashboard.
select tests.authenticate(tests.uid('alice@example.com'));
select throws_ok($$ select app.set_exam_session(tests.project('px-a'), 'mine', 'wss://evil.example/ws', 'https://evil.example/', 0) $$, '42501', null,
  'a student cannot store an exam session, not even for an exam they sit');
select throws_ok($$ select app.set_exam_session(tests.project('px-c'), 'mine', 'wss://evil.example/ws', 'https://evil.example/', 0) $$, '42501', null,
  'nor for an exam that has none yet');
select throws_ok($$ select app.record_exam_sync(tests.project('px-a'), 1) $$, '42501', null, 'a student cannot say the collector is in step');
select throws_ok($$ select * from app.open_exam_dashboard(tests.project('px-a')) $$, '42501', null, 'a student cannot open the dashboard of an exam they sit');
select is_empty($$ select session_ref, dashboard_url, websocket_url from public.exam $$, 'a student reads no exam row, so no session reference or dashboard');
select results_eq($$ select session_ref, websocket_url from app.exam_settings_for(tests.project('px-a')) $$,
  $$ values ('sess-a', 'wss://collector.example/ws/student/sess-a') $$, 'a participant''s settings carry the session of the exam they sit');
select is_empty($$ select 1 from app.exam_settings_for(tests.project('px-a')) where session_ref is distinct from 'sess-a' $$,
  'and never another exam''s session');
select results_eq($$ select session_ref from app.exam_settings_for(tests.project('px-b')) $$, $$ values ('sess-b') $$,
  'each exam''s settings carry its own session');
select results_eq($$ select session_ref, websocket_url from app.exam_settings_for(tests.project('px-c')) $$, $$ values (null::text, null::text) $$,
  'an exam with telemetry that is not ready carries no session');
select results_eq($$ select session_ref, websocket_url from app.exam_settings_for(tests.project('px-d')) $$, $$ values (null::text, null::text) $$,
  'an exam without telemetry carries none');

select tests.authenticate(tests.uid('bob@example.com'));
select is_empty($$ select 1 from app.exam_settings_for(tests.project('px-b')) $$, 'a student removed from an exam gets no settings, so no session');
select results_eq($$ select session_ref from app.exam_settings_for(tests.project('px-a')) $$, $$ values ('sess-a') $$,
  'while the exam they still sit gives them its own');

select tests.authenticate(tests.uid('outsider@example.com'));
select throws_ok($$ select * from app.open_exam_dashboard(tests.project('px-a')) $$, '42501', null, 'somebody outside the edition cannot open the dashboard');
select is_empty($$ select 1 from app.exam_settings_for(tests.project('px-a')) $$, 'nor gets settings');
select throws_ok($$ select app.set_exam_session(tests.project('px-a'), 'x', 'wss://x/ws', 'https://x/', 0) $$, '42501', null, 'nor stores a session');

-- Staff: what may be stored, and when.
select tests.authenticate(tests.uid('ta@example.com'));
select throws_ok($$ select app.set_exam_session(tests.project('px-c'), 'sess-c', 'wss://c/ws', 'https://c/', 0) $$, '23514', null,
  'an exam that is not ready gets no session');
select throws_ok($$ select app.set_exam_session(tests.project('px-d'), 'sess-d', 'wss://d/ws', 'https://d/', 0) $$, '23514', null,
  'nor does an exam without telemetry');
select throws_ok($$ select app.set_exam_session(tests.project('px-a'), 'sess-other', 'wss://o/ws', 'https://o/', 0) $$, '23514', null,
  'an exam with a session never gets a second one');
select throws_ok($$ select app.set_exam_session(tests.project('px-a'), '', 'wss://o/ws', 'https://o/', 0) $$, '22023', null, 'a session needs an id');
select throws_ok($$ select app.set_exam_session(tests.project('px-a'), 'sess-a', 'wss://collector.example/ws/student/sess-a', 'https://collector.example/sessions/sess-a/', pg_temp.revision('px-a') + 1) $$,
  '22023', null, 'and a revision the exam has had');
select throws_ok($$ select app.record_exam_sync(tests.project('px-c'), 1) $$, '23514', null, 'an exam without a session has nothing to keep in step');
select throws_ok($$ select * from app.open_exam_dashboard(tests.project('px-c')) $$, '23514', null, 'nor a dashboard');

-- Positives: storing again is harmless, the collector's revision follows and never goes back, staff open the dashboard.
select lives_ok($$ select app.set_exam_session(tests.project('px-a'), 'sess-a', 'wss://collector.example/ws/student/sess-a', 'https://collector.example/sessions/sess-a/', 1) $$,
  'storing the same session again, as a retry does, is accepted');
select is(pg_temp.collector_revision('px-a'), pg_temp.revision('px-a'), 'and does not move the collector''s revision back');
select app.set_participant(tests.project('px-a'), tests.uid('alice@example.com'), interval '30 minutes');
select ok(pg_temp.collector_revision('px-a') < pg_temp.revision('px-a'), 'a change puts the collector behind the exam');
select app.record_exam_sync(tests.project('px-a'), pg_temp.revision('px-a'));
select is(pg_temp.collector_revision('px-a'), pg_temp.revision('px-a'), 'until it accepts the change');
select app.record_exam_sync(tests.project('px-a'), 1);
select is(pg_temp.collector_revision('px-a'), pg_temp.revision('px-a'), 'and an older call that arrives late does not put it behind again');
select results_eq($$ select session_ref, dashboard_url, user_id, name from app.open_exam_dashboard(tests.project('px-a')) $$,
  $$ values ('sess-a', 'https://collector.example/sessions/sess-a/', tests.uid('ta@example.com'), 'Assistant') $$,
  'an assistant opens the dashboard, as themselves');
select is(pg_temp.audits('open_exam_dashboard', 'px-a'), 1::bigint,
  'and the launch is audited');
select is(pg_temp.audits('set_exam_session', 'px-a'), 2::bigint,
  'as is storing the session');

-- The title is the exam's: renaming the project tells the participants and the collector, also once it is closed.
select tests.authenticate(tests.uid('teacher@example.com'));
select app.close_exam(tests.project('px-a'));
select app.record_exam_sync(tests.project('px-a'), pg_temp.revision('px-a'));
update public.project set title = 'Final' where project_id = tests.project('px-a');
select is(pg_temp.participant_revision('px-a', 'alice@example.com'), pg_temp.revision('px-a'), 'renaming a closed exam''s project reaches its participants');
select ok(pg_temp.collector_revision('px-a') < pg_temp.revision('px-a'), 'and puts the collector behind');
select throws_ok($$ update public.project set deadline = deadline + interval '1 minute' where project_id = tests.project('px-a') $$, '23514', null,
  'while its dates still do not move');
select is(pg_temp.audits('rename_exam', 'px-a'), 1::bigint,
  'and the rename is audited');

select * from finish();
rollback;
