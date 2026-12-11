/**
 * SPDX-License-Identifier: MIT
 */
import { spawn } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import type { NodeDistribution } from '../common/node-distribution';

/** How {@link installNode} gets an archive's bytes: the backend's request service, which follows the proxy settings. */
export type Download = (url: string) => Promise<Uint8Array>;
/** How {@link installNode} unpacks `archive` into the empty folder `destination`: {@link systemTar} unless a test says. */
export type Extract = (archive: string, destination: string) => Promise<void>;

/** Where {@link installNode} puts a release, and how it gets and unpacks one. */
export interface NodeInstallOptions {
    /** The folder every installed release is a folder of, created if missing. */
    readonly toolchainsDir: string;
    /** The release and platform to install. */
    readonly distribution: NodeDistribution;
    readonly download: Download;
    readonly extract?: Extract;
    /** Told each step, in a sentence. */
    readonly onProgress?: (message: string) => void;
}

/** Returns `relative`, a `/`-separated path of a distribution, under `root`. */
export function under(root: string, relative: string): string {
    return path.join(root, ...relative.split('/'));
}

/**
 * Returns the folder `options.distribution` is installed in, under `options.toolchainsDir`, installing it first if it
 * is not there: the archive is downloaded, refused unless its SHA-256 is the distribution's, unpacked into a fresh
 * folder beside the install and moved into place in one rename, so a folder of the release's name is always a whole
 * release. Another window installing the same release at the same time is fine: whichever rename comes second finds
 * the folder there, and keeps it. A folder of the release's name without `node` in it, what is left of an install
 * deleted halfway or of a disk that filled, is replaced.
 *
 * Rejects, saying why in a sentence, when the download fails, the sum differs or the archive does not unpack; nothing
 * is left behind but the toolchains folder.
 */
export async function installNode(options: NodeInstallOptions): Promise<string> {
    const { toolchainsDir, distribution, download, extract = systemTar, onProgress } = options;
    const target = path.join(toolchainsDir, distribution.name);
    if (await isFile(under(target, distribution.node))) {
        return target;
    }
    await fs.mkdir(toolchainsDir, { recursive: true });
    await removeAbandonedWork(toolchainsDir);
    onProgress?.(`Downloading Node.js ${distribution.version}…`);
    let bytes: Uint8Array;
    try {
        bytes = await download(distribution.url);
    } catch (e) {
        throw new Error(`Node.js ${distribution.version} could not be downloaded from ${distribution.url}: ${messageOf(e)}`);
    }
    const sum = createHash('sha256').update(bytes).digest('hex');
    if (sum !== distribution.sha256) {
        throw new Error(`The Node.js ${distribution.version} download from ${distribution.url} is not the published release (its SHA-256 is ${sum}), so it was not installed.`);
    }
    const work = path.join(toolchainsDir, `.install-${randomBytes(6).toString('hex')}`);
    try {
        await fs.mkdir(work);
        const archive = path.join(work, distribution.archive);
        await fs.writeFile(archive, bytes);
        onProgress?.(`Unpacking Node.js ${distribution.version}…`);
        const unpacked = path.join(work, 'unpacked');
        await fs.mkdir(unpacked);
        await extract(archive, unpacked);
        const release = path.join(unpacked, distribution.name);
        if (!(await isFile(under(release, distribution.node)))) {
            throw new Error(`The Node.js ${distribution.version} archive has no ${distribution.name}/${distribution.node}.`);
        }
        await moveIntoPlace(release, target, under(target, distribution.node));
    } finally {
        await fs.rm(work, { recursive: true, force: true });
    }
    return target;
}

/** The errors a rename into place may fail with for a while, or until what is in the way is removed. */
const RETRIED = new Set(['ENOTEMPTY', 'EEXIST', 'EPERM', 'EACCES', 'EBUSY']);

/**
 * Renames the unpacked `release` to `target`, unless `node`, the executable under `target`, is already there: another
 * install got there first, and its folder is whole, as it was renamed into place too. What is at `target` without
 * `node` is a damaged install, removed so the rename can go on. On Windows a rename can fail for a moment while a virus
 * scanner reads the new files (`EPERM`, `EBUSY`), so a failure is tried again a few times before it is reported.
 */
async function moveIntoPlace(release: string, target: string, node: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
        try {
            await fs.rename(release, target);
            return;
        } catch (e) {
            if (await isFile(node)) {
                return;
            }
            if (attempt === 5 || !RETRIED.has(codeOf(e))) {
                throw e;
            }
            await fs.rm(target, { recursive: true, force: true });
            await new Promise(resolve => setTimeout(resolve, 100 * attempt));
        }
    }
}

/** How old an install's work folder is before another install takes it for abandoned (by a crash, or a closed IDE). */
const ABANDONED_AFTER = 60 * 60 * 1000;

/** Removes the work folders (`.install-*`) in `toolchainsDir` that are older than {@link ABANDONED_AFTER}. */
async function removeAbandonedWork(toolchainsDir: string): Promise<void> {
    for (const name of await fs.readdir(toolchainsDir).catch(() => [])) {
        if (name.startsWith('.install-')) {
            const work = path.join(toolchainsDir, name);
            const stat = await fs.stat(work).catch(() => undefined);
            if (stat !== undefined && Date.now() - stat.mtimeMs > ABANDONED_AFTER) {
                await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
            }
        }
    }
}

/** Returns the `code` of a Node.js system error (`ENOENT`, …), or `''`. */
function codeOf(e: unknown): string {
    const code: unknown = e instanceof Error ? Reflect.get(e, 'code') : undefined;
    return typeof code === 'string' ? code : '';
}

/**
 * Unpacks `archive` into `destination` with the system's `tar`: GNU tar or bsdtar on Linux and macOS, and on Windows
 * the bsdtar in System32 by its full path, since a `tar` earlier on the `PATH` (Git's, say) may not read zip.
 */
export function systemTar(archive: string, destination: string): Promise<void> {
    const windows = process.platform === 'win32';
    const tar = windows ? path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    const args = windows ? ['-xf', archive, '-C', destination] : ['-xzf', archive, '-C', destination];
    return new Promise((resolve, reject) => {
        const child = spawn(tar, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
        let stderr = '';
        child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
        child.on('error', e => reject(new Error(`tar could not be started to unpack Node.js: ${e.message}`)));
        child.on('close', code => (code === 0 ? resolve() : reject(new Error(`tar could not unpack Node.js (exit ${code}): ${stderr.trim()}`))));
    });
}

/** Returns whether `file` is a regular file (or a link to one). */
async function isFile(file: string): Promise<boolean> {
    try {
        return (await fs.stat(file)).isFile();
    } catch {
        return false;
    }
}

/** Returns what `e` says, for a sentence. */
export function messageOf(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}
