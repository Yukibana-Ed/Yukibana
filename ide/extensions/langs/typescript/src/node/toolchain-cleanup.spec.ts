/**
 * SPDX-License-Identifier: MIT
 */
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { LAST_USED, markUsed, removeUnused, UNUSED_AFTER } from './toolchain-cleanup';

let dir: string;
beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yukibana-cleanup-'));
});
afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
});

const DAY = 24 * 60 * 60 * 1000;

/** Makes the release folder `name`, installed `installedAgo` ago, and last used `usedAgo` ago if given. */
async function release(name: string, installedAgo: number, usedAgo?: number): Promise<void> {
    const folder = path.join(dir, name);
    await fs.mkdir(path.join(folder, 'bin'), { recursive: true });
    if (usedAgo !== undefined) {
        await fs.writeFile(path.join(folder, LAST_USED), '');
        const used = new Date(Date.now() - usedAgo);
        await fs.utimes(path.join(folder, LAST_USED), used, used);
    }
    const installed = new Date(Date.now() - installedAgo);
    await fs.utimes(folder, installed, installed);
}

async function file(name: string, ago: number): Promise<void> {
    await fs.writeFile(path.join(dir, name), '');
    const time = new Date(Date.now() - ago);
    await fs.utimes(path.join(dir, name), time, time);
}

test('removes the releases and launchers no IDE used for a while, and keeps the rest', async () => {
    await release('node-v24.21.0-linux-x64', 90 * DAY, 40 * DAY);
    await release('node-v22.1.0-linux-x64', 60 * DAY);
    await release('node-v24.20.0-linux-x64', 90 * DAY, 2 * DAY);
    await release('node-v24.22.1-linux-x64', 90 * DAY);
    await file('page-launcher-0123456789ab.mjs', 31 * DAY);
    await file('page-launcher-ba9876543210.mjs', DAY);
    await file('notes.txt', 400 * DAY);
    await fs.mkdir(path.join(dir, '.install-abc'));

    const removed = await removeUnused(dir, new Set(['node-v24.22.1-linux-x64']));

    expect(removed.sort()).toEqual(['node-v22.1.0-linux-x64', 'node-v24.21.0-linux-x64', 'page-launcher-0123456789ab.mjs']);
    expect((await fs.readdir(dir)).sort()).toEqual(['.install-abc', 'node-v24.20.0-linux-x64', 'node-v24.22.1-linux-x64', 'notes.txt', 'page-launcher-ba9876543210.mjs']);
});

test('a release marked used is kept, however old its install', async () => {
    await release('node-v24.21.0-linux-x64', 90 * DAY, 90 * DAY);
    await markUsed(path.join(dir, 'node-v24.21.0-linux-x64'), 'release');
    await file('page-launcher-0123456789ab.mjs', 90 * DAY);
    await markUsed(path.join(dir, 'page-launcher-0123456789ab.mjs'), 'launcher');

    expect(await removeUnused(dir, new Set())).toEqual([]);
    expect(await removeUnused(dir, new Set(), Date.now() + UNUSED_AFTER + DAY)).toHaveLength(2);
});

test('a missing toolchains folder, or a release that cannot be marked, is no error', async () => {
    await expect(removeUnused(path.join(dir, 'none'), new Set())).resolves.toEqual([]);
    await expect(markUsed(path.join(dir, 'none'), 'release')).resolves.toBeUndefined();
});
