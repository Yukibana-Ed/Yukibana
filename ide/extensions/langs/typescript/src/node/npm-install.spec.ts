/**
 * SPDX-License-Identifier: MIT
 */
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { installState, lockfileOutOfSync, npmInstallArgs, putFirstOnPath, stampOf, toolchainEnv, writeStamp } from './npm-install';

let root: string;
beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'yukibana-npm-'));
});
afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
});

test('a project without package.json has nothing to install', async () => {
    const state = await installState(root, '24.22.1');
    expect(state.manifest).toBe(false);
    expect(state.upToDate).toBe(false);
});

test('packages are up to date only when installed from the same package.json, lockfile and Node.js', async () => {
    await fs.writeFile(path.join(root, 'package.json'), '{"name":"a"}');
    const first = await installState(root, '24.22.1');
    expect(first).toMatchObject({ manifest: true, lockfile: false, upToDate: false });
    await writeStamp(root, first.stamp);
    expect((await installState(root, '24.22.1')).upToDate).toBe(true);
    expect((await installState(root, '24.23.0')).upToDate).toBe(false);
    await fs.writeFile(path.join(root, 'package-lock.json'), '{}');
    const locked = await installState(root, '24.22.1');
    expect(locked).toMatchObject({ lockfile: true, upToDate: false });
    await writeStamp(root, locked.stamp);
    await fs.writeFile(path.join(root, 'package.json'), '{"name":"a","dependencies":{"p5":"2.4.0"}}');
    expect((await installState(root, '24.22.1')).upToDate).toBe(false);
    expect(stampOf('1', 'a', undefined)).not.toBe(stampOf('1', 'a', ''));
});

test('npm installs quietly, without audits, funding messages or update notices', () => {
    expect(npmInstallArgs('/n/npm-cli.js', 'ci')).toEqual(['/n/npm-cli.js', 'ci', '--no-audit', '--no-fund', '--no-update-notifier']);
    expect(npmInstallArgs('/n/npm-cli.js', 'install')[1]).toBe('install');
});

test('a lockfile that disagrees with package.json is told from other npm ci failures', () => {
    // What npm 11 prints when a dependency was added to package.json by hand.
    const outOfSync = [
        'npm error code EUSAGE',
        'npm error',
        '`npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.',
        'npm error Missing: left-pad@1.3.0 from lock file',
    ].join('\n');
    expect(lockfileOutOfSync(outOfSync)).toBe(true);
    expect(lockfileOutOfSync('npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org/p5 failed')).toBe(false);
    expect(lockfileOutOfSync('npm error code EUSAGE\nnpm error Usage: npm ci')).toBe(false);
});

test("the IDE's terminals and debuggers find the installed node first, once however often it is put there", () => {
    const env: Record<string, string | undefined> = { Path: 'C:\\Windows' };
    putFirstOnPath(env, 'C:\\node', ';');
    putFirstOnPath(env, 'C:\\node', ';');
    expect(env).toEqual({ Path: 'C:\\node;C:\\Windows' });
});

test("a project's programs find the installed node first, under the PATH's own spelling, and never Electron's settings", () => {
    const env = toolchainEnv('/t/bin', { PATH: '/usr/bin', ELECTRON_RUN_AS_NODE: '1', HOME: '/h' }, ':');
    expect(env).toEqual({ PATH: '/t/bin:/usr/bin', HOME: '/h', npm_config_update_notifier: 'false' });
    expect(toolchainEnv('C:\\t', { Path: 'C:\\Windows' }, ';')['Path']).toBe('C:\\t;C:\\Windows');
    expect(toolchainEnv('/t/bin', {}, ':')['PATH']).toBe('/t/bin');
});
