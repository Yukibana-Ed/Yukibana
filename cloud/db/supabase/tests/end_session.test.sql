-- Ending one of one's own sessions, which the IDE and the CLI log out with.
begin;
select plan(7);

select tests.create_user('ada@example.com', 'Ada', 'ada');
select tests.create_user('bob@example.com', 'Bob', 'bob');
insert into auth.sessions (id, user_id, created_at, updated_at)
values ('00000000-0000-4000-8000-00000000a001', tests.uid('ada@example.com'), now(), now()),
       ('00000000-0000-4000-8000-00000000a002', tests.uid('ada@example.com'), now(), now()),
       ('00000000-0000-4000-8000-00000000b001', tests.uid('bob@example.com'), now(), now());
insert into auth.refresh_tokens (instance_id, token, user_id, revoked, created_at, updated_at, session_id)
values ('00000000-0000-0000-0000-000000000000', 'ada-ide', tests.uid('ada@example.com')::text, false, now(), now(), '00000000-0000-4000-8000-00000000a001');

select throws_ok($$ select app.end_session('00000000-0000-4000-8000-00000000a001') $$, '42501', null, 'somebody signed out cannot end a session');

select tests.authenticate(tests.uid('ada@example.com'));
select is(app.end_session('00000000-0000-4000-8000-00000000a001'), true, 'Ada ends her session');
select is(app.end_session('00000000-0000-4000-8000-00000000a001'), false, 'ending it again ends nothing, and is not an error');
select is(app.end_session('00000000-0000-4000-8000-00000000b001'), false, 'she cannot end Bob''s');
select tests.clear_auth();

select is((select count(*) from auth.refresh_tokens where token = 'ada-ide'), 0::bigint, 'its refresh token goes with it');
select set_eq($$ select id from auth.sessions where user_id in (tests.uid('ada@example.com'), tests.uid('bob@example.com')) $$,
              $$ values ('00000000-0000-4000-8000-00000000a002'::uuid), ('00000000-0000-4000-8000-00000000b001'::uuid) $$,
              'her other session, the website in another browser, and Bob''s stay');
select ok(not has_function_privilege('anon', 'app.end_session(uuid)', 'execute'), 'anonymous callers may not call it');

select * from finish();
rollback;
