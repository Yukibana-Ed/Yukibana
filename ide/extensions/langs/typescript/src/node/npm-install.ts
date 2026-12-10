/**
 * SPDX-License-Identifier: MIT
 */
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';

/** The file, in `node_modules`, that says what the packages there were installed from. */
export const INSTALL_STAMP = '.yukibana-install';

/** What a project's packages would be installed from, and whether they already were. */
export interface InstallState {
    /** Whether the project has a `package.json`; without one there is nothing to install. */
    readonly manifest: boolean;
    /** Whether it has a `package-lock.json`, which `npm ci` installs exactly. */
    readonly lockfile: boolean;
    /** Names the `package.json`, the lockfile and the Node.js release together. */
    readonly stamp: string;
    /** Whether `node_modules` was installed from exactly that stamp. */
    readonly upToDate: boolean;
}

/** Returns the {@link InstallState} of the project at `root`, for Node.js `nodeVersion`. */
export async function installState(root: string, nodeVersion: string): Promise<InstallState> {
    const manifest = await readText(path.join(root, 'package.json'));
    const lock = await readText(path.join(root, 'package-lock.json'));
    const stamp = stampOf(nodeVersion, manifest ?? '', lock);
    const installed = await readText(path.join(root, 'node_modules', INSTALL_STAMP));
    return { manifest: manifest !== undefined, lockfile: lock !== undefined, stamp, upToDate: installed?.trim() === stamp };
}

/** Returns the stamp of an install by Node.js `nodeVersion` from `manifest` and `lock` (undefined: no lockfile). */
export function stampOf(nodeVersion: string, manifest: string, lock: string | undefined): string {
    return createHash('sha256')
        .update(`node ${nodeVersion}\0${manifest}\0${lock ?? '(no lockfile)'}`)
        .digest('hex');
}

/** Records in `root`'s `node_modules` that its packages were installed from `stamp`. */
export async function writeStamp(root: string, stamp: string): Promise<void> {
    const modules = path.join(root, 'node_modules');
    await fs.mkdir(modules, { recursive: true });
    await fs.writeFile(path.join(modules, INSTALL_STAMP), `${stamp}\n`);
}

/**
 * Returns the arguments to `node` that install a project's packages with npm's script `npmCli`: `npm ci`, which installs
 * exactly the lockfile and refuses one that disagrees with `package.json`, when there is a lockfile, else `npm
 * install`, which writes one. Without audits, funding messages or update notices, which a student cannot act on.
 */
export function npmInstallArgs(npmCli: string, lockfile: boolean): string[] {
    return [npmCli, lockfile ? 'ci' : 'install', '--no-audit', '--no-fund', '--no-update-notifier'];
}

/**
 * Returns the environment a program of the project runs in: the backend's, with `binDir` (the folder of `node`, `npm`
 * and `npx`) first on the `PATH`, under whichever spelling of `PATH` the environment uses (Windows says `Path`), and
 * without the variables that make Electron's own binary act as Node.js, which are the backend's business only.
 */
export function toolchainEnv(binDir: string, base: NodeJS.ProcessEnv = process.env, delimiter: string = path.delimiter): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(base)) {
        if (value !== undefined && !key.startsWith('ELECTRON_')) {
            env[key] = value;
        }
    }
    const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
    env[pathKey] = env[pathKey] ? `${binDir}${delimiter}${env[pathKey]}` : binDir;
    env['npm_config_update_notifier'] = 'false';
    return env;
}

/** Returns the text of `file`, or undefined when it cannot be read. */
async function readText(file: string): Promise<string | undefined> {
    try {
        return await fs.readFile(file, 'utf8');
    } catch {
        return undefined;
    }
}
