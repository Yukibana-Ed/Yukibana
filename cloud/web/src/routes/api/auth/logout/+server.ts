import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { LogoutJson } from '#lib/api.ts';
import { uuidOf } from '#lib/ids.ts';
import { asUser } from '#lib/server/db.ts';
import { answering, requireClaims, withContext } from '#lib/server/context.ts';

/** Ends the session whose access token is the request's bearer, as the IDE
 *  and the CLI log out: its refresh token stops working. Auth's own
 *  `/auth/v1/logout` refuses the tokens it issues to an OAuth client, which
 *  is how they log in, so the database ends it (`app.end_session`).
 *  `ended` is false when the session had already ended.
 *
 *  Requires: a bearer that is a session's access token, else 401. A
 *  browser logs out at /auth/logout. */
export const POST: RequestHandler = async event => {
    const claims = requireClaims(event);
    const bearer = event.request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (bearer === undefined) error(401, 'Send the session to end as a bearer; a browser logs out at /auth/logout.');
    // The claims were verified with this same bearer (hooks.server.ts); read again, for the one claim `Claims` leaves out.
    const { data } = await event.locals.supabase.auth.getClaims(bearer);
    const session = uuidOf(typeof data?.claims['session_id'] === 'string' ? data.claims['session_id'] : null);
    if (session === null) error(401, 'The token names no session.');
    const ended = await withContext(ctx =>
        answering('api/auth/logout', () => asUser(ctx.sql, claims, async tx => (await tx<{ ended: boolean }[]>`select app.end_session(${session}) as ended`)[0]?.ended ?? false)),
    );
    const body: LogoutJson = { ended };
    return json(body);
};
