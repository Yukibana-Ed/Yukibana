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
 * the folder there, and keeps it.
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
        try {
            await fs.rename(release, target);
        } catch (e) {
            // Another install got there first: its folder is whole, as it was renamed into place too.
            if (!(await isFile(under(target, distribution.node)))) {
                throw e;
            }
        }
    } finally {
        await fs.rm(work, { recursive: true, force: true });
    }
    return target;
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
