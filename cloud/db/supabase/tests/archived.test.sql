-- Archiving a project, restoring it, and deleting it for good: by an owner, or thirty days on by the purge.
begin;
select plan(31);

select tests.create_user('teacher@example.com', 'Teacher', 'teacher');
update public.app_user set role = 'teacher' where user_id = tests.uid('teacher@example.com');
select tests.create_user('ta@example.com', 'Assistant', 'ta');
select tests.create_user('student@example.com', 'Student', 'student');
select tests.create_user('outsider@example.com', 'Outsider', 'outsider');

select tests.authenticate(tests.uid('teacher@example.com'));
select app.create_course('T-ARC', 'Archive', '2026');
select app.enrol(tests.edition('T-ARC', '2026'), 'ta@example.com', 'assistant');
select app.enrol(tests.edition('T-ARC', '2026'), 'student@example.com');
insert into public.project (edition_id, slug, title, kind, available_after)
values (tests.edition('T-ARC', '2026'), 'arc-a', 'A', 'rust-cargo', now() - interval '1 day'),
       (tests.edition('T-ARC', '2026'), 'arc-b', 'B', 'rust-cargo', now() - interval '1 day'),
       (tests.edition('T-ARC', '2026'), 'arc-old', 'Old', 'rust-cargo', now() - interval '60 days');
update public.project set deadline = now() + interval '1 day' where slug = 'arc-a';
select app.publish_release(tests.project('arc-a'), null, 'v1', null, 'starters/arc-a', 1, decode(repeat('aa', 32), 'hex'), 'teacher/arc-a', 1, decode(repeat('bb', 32), 'hex'));
select app.publish_release(tests.project('arc-old'), null, 'v1', null, 'starters/arc-old', 1, decode(repeat('aa', 32), 'hex'), 'teacher/arc-old', 1, decode(repeat('bb', 32), 'hex'));

select tests.authenticate(tests.uid('student@example.com'));
insert into public.submission (edition_id, project_id, author_id, object_key, byte_size, sha256)
values (tests.edition('T-ARC', '2026'), tests.project('arc-a'), tests.uid('student@example.com'), 'submissions/arc-a', 1, decode(repeat('cc', 32), 'hex')),
       (tests.edition('T-ARC', '2026'), tests.project('arc-old'), tests.uid('student@example.com'), 'submissions/arc-old', 1, decode(repeat('dd', 32), 'hex'));

-- Who may archive: staff, and nobody else.
select throws_ok($$ select app.archive_project(tests.project('arc-a'), true) $$, '42501', null, 'a student cannot archive a project');
select tests.authenticate(tests.uid('outsider@example.com'));
select throws_ok($$ select app.archive_project(tests.project('arc-a'), true) $$, '42501', null, 'nor can somebody outside the edition');
select throws_ok($$ update public.project set archived_at = now() $$, '42501', null, 'and nobody archives by writing the column');
select tests.authenticate(tests.uid('ta@example.com'));
select lives_ok($$ select app.archive_project(tests.project('arc-a'), true) $$, 'an assistant archives a project');

-- An archived project is gone for its students, whatever its window says.
select tests.authenticate(tests.uid('student@example.com'));
select results_eq($$ select slug from public.project order by 1 $$, $$ values ('arc-b'), ('arc-old') $$, 'a student no longer sees the archived project');
select ok(not app.can_submit(tests.project('arc-a')), 'nor submits to it');
select is(app.current_starter(tests.project('arc-a')), null, 'nor downloads its starter');
select is(app.current_release(tests.project('arc-a')), null, 'nor learns of its release');
select is((select reason from app.submit_refusal(tests.project('arc-a'))), 'not_open', 'and a refused submission says it is not open');
select is((select at from app.submit_refusal(tests.project('arc-a'))), null, 'with no date to wait for');
select is_empty($$ select 1 from public.submission where object_key = 'submissions/arc-a' $$, 'nor reads their own submission to it');
select is(app.deadline_of(tests.project('arc-a')), null, 'nor learns its deadline through that submission');
select tests.authenticate(tests.uid('ta@example.com'));
select isnt(app.deadline_of(tests.project('arc-a')), null, 'which staff still read');
select tests.authenticate(tests.uid('student@example.com'));
select tests.authenticate(tests.uid('ta@example.com'));
select is(app.current_starter(tests.project('arc-a')), 'starters/arc-a', 'staff still see it and its starter');

-- Archiving twice keeps the first time, so the thirty days do not restart.
select tests.clear_auth();
update public.project set archived_at = now() - interval '5 days' where slug = 'arc-a';
select tests.authenticate(tests.uid('ta@example.com'));
select app.archive_project(tests.project('arc-a'), true);
select ok((select archived_at < now() - interval '4 days' from public.project where slug = 'arc-a'), 'archiving an archived project keeps when it was archived');

-- Restoring brings it back as it was.
select tests.authenticate(tests.uid('ta@example.com'));
select app.archive_project(tests.project('arc-a'), false);
select tests.authenticate(tests.uid('student@example.com'));
select ok(app.can_submit(tests.project('arc-a')), 'a restored project is open to its students again');
select isnt_empty($$ select 1 from public.submission where object_key = 'submissions/arc-a' $$, 'and their submission is theirs to read again');

-- Deleting for good: owners only, and only once archived.
select tests.authenticate(tests.uid('teacher@example.com'));
select throws_ok($$ select app.delete_project(tests.project('arc-a')) $$, '23514', null, 'a live project cannot be deleted; it is archived first');
select app.archive_project(tests.project('arc-a'), true);
select tests.authenticate(tests.uid('ta@example.com'));
select throws_ok($$ select app.delete_project(tests.project('arc-a')) $$, '42501', null, 'an assistant cannot delete a project');
select tests.authenticate(tests.uid('student@example.com'));
select throws_ok($$ select app.delete_project(tests.project('arc-a')) $$, '42501', null, 'nor can a student');
select tests.authenticate(tests.uid('teacher@example.com'));
select results_eq($$ select k from app.delete_project(tests.project('arc-a')) k order by 1 $$,
  $$ values ('starters/arc-a'), ('submissions/arc-a'), ('teacher/arc-a') $$,
  'an owner deletes an archived project, and is handed the key of every object it had');
select tests.clear_auth();
select is_empty($$ select 1 from public.project where slug = 'arc-a' $$, 'the project is gone');
select is_empty($$ select 1 from public.submission where object_key = 'submissions/arc-a' $$, 'and its submissions with it');
select is_empty($$ select 1 from public.project_release where starter_key = 'starters/arc-a' $$, 'and its releases');
select is((select subject->>'submissions' from public.audit_log where action = 'delete_project' and subject->>'slug' = 'arc-a'), '1',
  'and the audit log says what went, by whom');

-- The purge: as the publisher, it deletes what was archived thirty days ago or more, and nothing else.
select tests.authenticate(tests.uid('teacher@example.com'));
select app.archive_project(tests.project('arc-b'), true);
select app.archive_project(tests.project('arc-old'), true);
select tests.clear_auth();
update public.project set archived_at = now() - app.archive_retention() - interval '1 minute' where slug = 'arc-old';
update public.project set archived_at = now() - app.archive_retention() + interval '1 minute' where slug = 'arc-b';
create temporary table purged (key text);
grant insert on purged to yukibana_publisher;
select tests.as_publisher();
insert into purged select app.purge_archived_projects();
select tests.clear_auth();
select results_eq($$ select key from purged order by 1 $$,
  $$ values ('starters/arc-old'), ('submissions/arc-old'), ('teacher/arc-old') $$,
  'the purge deletes a project archived more than thirty days ago and hands back its objects');
select results_eq($$ select slug from public.project where edition_id = tests.edition('T-ARC', '2026') $$,
  $$ values ('arc-b') $$, 'and keeps one archived a minute short of thirty days');
select is((select actor from public.audit_log where action = 'delete_project' and subject->>'slug' = 'arc-old'), null,
  'its audit row names no person');

-- Only the publisher runs the purge.
select tests.authenticate(tests.uid('teacher@example.com'));
select throws_ok($$ select app.purge_archived_projects() $$, '42501', null, 'nobody signed in can run the purge');
select throws_ok($$ select app.remove_project(tests.project('arc-b'), null) $$, '42501', null, 'nor delete a project past the checks');

-- A duplicate of the edition leaves archived projects behind (arc-b is archived, arc-a and arc-old are gone).
select tests.authenticate(tests.uid('teacher@example.com'));
insert into public.project (edition_id, slug, title, kind) values (tests.edition('T-ARC', '2026'), 'arc-live', 'Live', 'rust-cargo');
select app.duplicate_edition(tests.edition('T-ARC', '2026'), '2027');
select results_eq($$ select slug from public.project where edition_id = tests.edition('T-ARC', '2027') order by 1 $$,
  $$ values ('arc-live') $$, 'a duplicate of the edition leaves the archived project out');

select * from finish();
rollback;
