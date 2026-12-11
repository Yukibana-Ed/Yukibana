-- Ends one of the caller's sessions, for the IDE and the CLI to log out with.
--
-- They logged out with Auth's own `POST /auth/v1/logout?scope=local`. Auth 2.198 (supabase/auth#2898) refuses every access token issued to an
-- OAuth client on its account endpoints, `/logout` among them, and the IDE and the CLI log in through the website as such a client: their
-- logout answered 403 and left the session, and its refresh token, alive. Auth offers an OAuth client no other way to end its own session
-- (revoking the grant ends every session of that client, on all the person's machines, and takes the person's website session to do). So the
-- registry ends it here, by the session id in the caller's verified token (POST /api/auth/logout).
--
-- Deleting the row in `auth.sessions` deletes its refresh tokens with it (their foreign key cascades), as Auth's own logout does. The access
-- token already issued keeps working until it expires, at most an hour, as after Auth's own logout.

set local lock_timeout = '10s';
set local statement_timeout = '5min';

-- Ends the caller's session `session`: its refresh tokens stop working. Returns true iff it ended one; false when the caller has no such
-- session (already ended, or never theirs), so that a second logout is not an error and nobody learns whether a session id exists.
--
-- Requires: a signed-in caller, else 42501.
create or replace function app.end_session(session uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'Only a signed-in account can end its session.' using errcode = '42501';
  end if;
  delete from auth.sessions s where s.id = session and s.user_id = (select auth.uid());
  return found;
end
$$;

revoke all on function app.end_session(uuid) from public, anon;
grant execute on function app.end_session(uuid) to authenticated;
