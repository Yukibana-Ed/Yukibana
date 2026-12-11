/**
 * SPDX-License-Identifier: MIT
 */
import { promises as fs } from 'fs';
import * as path from 'path';

/**
 * The file in an installed Node.js release whose modification time says when an IDE last used the release. The
 * release's folder's own time is when it was installed, and a file's access time is not kept on every system.
 */
export const LAST_USED = '.yukibana-last-used';

/** How long a release, or a page launcher, that no IDE has used stays in the toolchains folder. */
export const UNUSED_AFTER = 30 * 24 * 60 * 60 * 1000;

/** The entries of the toolchains folder an IDE update leaves behind: Node.js releases and page launchers. */
const REPLACED = /^(node-v\d[^/\\]*|page-launcher-[0-9a-f]+\.mjs)$/;

/**
 * Says that `entry`, a Node.js release's folder or a page launcher, was used now: the release's {@link LAST_USED} file
 * is written, the launcher's time is set. Never rejects: an IDE that cannot write there still runs.
 */
export async function markUsed(entry: string, kind: 'release' | 'launcher'): Promise<void> {
    try {
        if (kind === 'release') {
            await fs.writeFile(path.join(entry, LAST_USED), '');
        } else {
            const now = new Date();
            await fs.utimes(entry, now, now);
        }
    } catch {
        // The release or launcher stays; it is only the cleanup that may take it for unused sooner.
    }
}

/**
 * Removes from `toolchainsDir` the Node.js releases and page launchers, other than those named in `keep`, that no IDE
 * has used for {@link UNUSED_AFTER}: those of earlier IDE versions. Several IDE versions may share the folder (a lab
 * machine, `YUKIBANA_TOOLCHAINS_DIR`), and each marks what it uses ({@link markUsed}), so only what none of them has
 * used for that long goes. A release without the file is judged by its folder's time, when it was installed. Returns
 * the names removed. Never rejects: what cannot be removed (a `node` still running on Windows) is left for next time,
 * and a release removed halfway is installed again whole by the IDE that wants it.
 */
export async function removeUnused(toolchainsDir: string, keep: ReadonlySet<string>, now: number = Date.now()): Promise<string[]> {
    const removed: string[] = [];
    for (const name of await fs.readdir(toolchainsDir).catch(() => [])) {
        if (!REPLACED.test(name) || keep.has(name)) {
            continue;
        }
        const entry = path.join(toolchainsDir, name);
        const used = await lastUsed(entry);
        if (used !== undefined && now - used > UNUSED_AFTER) {
            try {
                await fs.rm(entry, { recursive: true, force: true });
                removed.push(name);
            } catch {
                // Left for the next cleanup.
            }
        }
    }
    return removed;
}

/** Returns when `entry` was last used, in milliseconds, or undefined if it is gone. */
async function lastUsed(entry: string): Promise<number | undefined> {
    const stat = await fs.stat(entry).catch(() => undefined);
    if (stat === undefined) {
        return undefined;
    }
    if (!stat.isDirectory()) {
        return stat.mtimeMs;
    }
    const marked = await fs.stat(path.join(entry, LAST_USED)).catch(() => undefined);
    return Math.max(stat.mtimeMs, marked?.mtimeMs ?? 0);
}
