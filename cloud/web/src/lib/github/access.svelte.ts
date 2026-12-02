/** The person's GitHub, as a page sees it, kept up to date without a reload.
 *
 *  A page asks `GET /auth/github/repositories` (the Worker asks GitHub with
 *  this browser's connection) and asks again whenever GitHub may have
 *  changed: when the window GitHub was opened in ends on
 *  `/auth/github/done` (`announceGitHub`, heard on a BroadcastChannel by
 *  every page of this site in the browser), when the person comes back to
 *  the page, and every few seconds for a while after a GitHub window was
 *  opened, since GitHub's settings pages do not always come back. So a repository
 *  added on GitHub appears by itself.
 *
 *  Browser only. Nothing here holds a token: the connection is an httpOnly
 *  cookie the Worker reads.
 */

import type { GitHubAccess, Pickable } from './types';

/** The BroadcastChannel the done page speaks on. */
const CHANNEL = 'yukibana-github';
/** The name of the window GitHub opens in: one at a time, reused. */
export const GITHUB_WINDOW = 'yukibana-github';
/** How often to ask while a GitHub window may be changing something. */
const POLL_MS = 4000;
/** How long after a GitHub window was opened to keep asking. */
const POLL_FOR_MS = 3 * 60_000;

/** Tells every page of this site open in this browser that GitHub changed
 *  (a connection was made, an installation configured), so they ask again.
 *  Does nothing where BroadcastChannel is missing. */
export function announceGitHub(): void {
    if (typeof BroadcastChannel === 'undefined') return;
    const c = new BroadcastChannel(CHANNEL);
    // A BroadcastChannel reaches this origin's pages only, and takes no target origin: the rule is for windows.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    c.postMessage('changed');
    c.close();
}

/** Opens `url` (or nothing yet, for a form to post into) in the GitHub
 *  window, a tab beside the page, and returns it, or null when the browser
 *  refused. Call it from a click: browsers refuse a new window any later.
 *  A tab, not a popup window: password managers (Bitwarden among them)
 *  take a popup window's page to be the site of the normal window behind
 *  it, so they offer this site's logins and passkeys on GitHub's. The
 *  window keeps its `opener`: it only ever shows github.com and this site,
 *  and cutting it (`noopener`, or setting it to null) makes the browser
 *  refuse to reuse the window by its name. */
export function openGitHubWindow(url = ''): Window | null {
    return window.open(url === '' ? 'about:blank' : url, GITHUB_WINDOW);
}

/** The repository `fullName` if the person may link it now, else null (not
 *  created yet, not visible to the App, or not theirs to link). */
export async function linkable(fullName: string): Promise<Pickable | null> {
    const r = await fetch(`/auth/github/repositories?name=${encodeURIComponent(fullName)}`, { credentials: 'same-origin' });
    if (!r.ok) return null;
    const body = (await r.json()) as { repository: Pickable | null };
    return body.repository;
}

/** One page's view of the person's GitHub. */
export class GitHubState {
    /** What was last heard; null until the first answer. */
    current = $state<GitHubAccess | null>(null);
    /** A sentence when asking failed (not GitHub's own failure, which is in
     *  `current.failed`), else null. */
    error = $state<string | null>(null);

    #asking: Promise<void> | null = null;
    #again = false;
    #pollUntil = 0;

    /** Asks again; a call while asking asks once more after. */
    async reload(): Promise<void> {
        if (this.#asking !== null) {
            this.#again = true;
            return this.#asking;
        }
        this.#asking = (async () => {
            do {
                this.#again = false;
                try {
                    const r = await fetch('/auth/github/repositories', { credentials: 'same-origin' });
                    if (!r.ok) throw new Error(`the registry answered ${r.status}`);
                    this.current = (await r.json()) as GitHubAccess;
                    this.error = null;
                } catch (e) {
                    this.error = `Could not ask GitHub: ${e instanceof Error ? e.message : String(e)}.`;
                }
            } while (this.#again);
        })().finally(() => (this.#asking = null));
        return this.#asking;
    }

    /** Keeps asking every few seconds, while the page is visible, for a
     *  while: after a GitHub window was opened. */
    pollForAWhile(): void {
        this.#pollUntil = Date.now() + POLL_FOR_MS;
    }

    /** Asks now, and again whenever GitHub may have changed, until the
     *  returned function is called (an `$effect` returns it). */
    watch(): () => void {
        void this.reload();
        const again = (): void => void this.reload();
        const visible = (): void => {
            if (document.visibilityState === 'visible') again();
        };
        window.addEventListener('focus', again);
        document.addEventListener('visibilitychange', visible);
        const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
        channel?.addEventListener('message', again);
        const timer = setInterval(() => {
            if (Date.now() < this.#pollUntil && document.visibilityState === 'visible') again();
        }, POLL_MS);
        return () => {
            window.removeEventListener('focus', again);
            document.removeEventListener('visibilitychange', visible);
            channel?.close();
            clearInterval(timer);
        };
    }
}
