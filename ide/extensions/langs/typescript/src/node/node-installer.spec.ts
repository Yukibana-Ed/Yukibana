/**
 * SPDX-License-Identifier: MIT
 */
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { NodeDistribution } from '../common/node-distribution';
import { installNode } from './node-installer';

let scratch: string;
beforeEach(async () => {
    scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'yukibana-node-'));
});
afterEach(async () => {
    await fs.rm(scratch, { recursive: true, force: true });
});

/** A release archive made with the system's tar, laid out as nodejs.org's (only `bin/node`), and its distribution. */
async function fakeRelease(): Promise<{ bytes: Uint8Array; distribution: NodeDistribution }> {
    const name = 'node-v0.0.1-linux-x64';
    const source = path.join(scratch, 'source');
    await fs.mkdir(path.join(source, name, 'bin'), { recursive: true });
    await fs.writeFile(path.join(source, name, 'bin', 'node'), '#!/bin/sh\necho node\n', { mode: 0o755 });
    const archive = path.join(scratch, `${name}.tar.gz`);
    execFileSync('tar', ['-czf', archive, '-C', source, name]);
    const bytes = new Uint8Array(await fs.readFile(archive));
    return {
        bytes,
        distribution: {
            version: '0.0.1',
            name,
            archive: `${name}.tar.gz`,
            url: `https://example.invalid/${name}.tar.gz`,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            binDir: 'bin',
            node: 'bin/node',
            npmCli: 'lib/node_modules/npm/bin/npm-cli.js',
        },
    };
}

test.skipIf(process.platform === 'win32')('installs a release once, as a whole folder, and leaves nothing else behind', async () => {
    const { bytes, distribution } = await fakeRelease();
    const toolchainsDir = path.join(scratch, 'toolchains');
    const downloads: string[] = [];
    const steps: string[] = [];
    const options = { toolchainsDir, distribution, download: async (url: string) => (downloads.push(url), bytes), onProgress: (m: string) => steps.push(m) };
    const dir = await installNode(options);
    expect(dir).toBe(path.join(toolchainsDir, distribution.name));
    expect(await fs.readFile(path.join(dir, 'bin', 'node'), 'utf8')).toContain('echo node');
    expect((await fs.stat(path.join(dir, 'bin', 'node'))).mode & 0o111).not.toBe(0);
    expect(await fs.readdir(toolchainsDir)).toEqual([distribution.name]);
    expect(steps).toEqual(['Downloading Node.js 0.0.1…', 'Unpacking Node.js 0.0.1…']);
    expect(await installNode(options)).toBe(dir);
    expect(downloads).toEqual([distribution.url]);
});

test.skipIf(process.platform === 'win32')('two installs at once both end with the one folder', async () => {
    const { bytes, distribution } = await fakeRelease();
    const toolchainsDir = path.join(scratch, 'toolchains');
    const options = { toolchainsDir, distribution, download: async () => bytes };
    const [a, b] = await Promise.all([installNode(options), installNode(options)]);
    expect(a).toBe(b);
    expect(await fs.readdir(toolchainsDir)).toEqual([distribution.name]);
});

test.skipIf(process.platform === 'win32')('replaces a damaged install, a folder of the release without node, and abandoned work', async () => {
    const { bytes, distribution } = await fakeRelease();
    const toolchainsDir = path.join(scratch, 'toolchains');
    const damaged = path.join(toolchainsDir, distribution.name);
    await fs.mkdir(path.join(damaged, 'lib'), { recursive: true });
    await fs.writeFile(path.join(damaged, 'lib', 'left-over'), '');
    const abandoned = path.join(toolchainsDir, '.install-abandoned');
    const recent = path.join(toolchainsDir, '.install-recent');
    await fs.mkdir(abandoned);
    await fs.mkdir(recent);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await fs.utimes(abandoned, yesterday, yesterday);
    const dir = await installNode({ toolchainsDir, distribution, download: async () => bytes });
    expect(await fs.readFile(path.join(dir, 'bin', 'node'), 'utf8')).toContain('echo node');
    expect((await fs.readdir(toolchainsDir)).sort()).toEqual(['.install-recent', distribution.name]);
});

test('an archive whose sum is not the published one is refused, and nothing is installed', async () => {
    const { bytes, distribution } = await fakeRelease();
    const toolchainsDir = path.join(scratch, 'toolchains');
    const tampered = Uint8Array.from(bytes);
    tampered[tampered.length - 1] ^= 1;
    await expect(installNode({ toolchainsDir, distribution, download: async () => tampered })).rejects.toThrow(/is not the published release/);
    expect(await fs.readdir(toolchainsDir)).toEqual([]);
});

test('a failed download says where from, and an archive without node is refused', async () => {
    const { distribution } = await fakeRelease();
    const toolchainsDir = path.join(scratch, 'toolchains');
    await expect(
        installNode({
            toolchainsDir,
            distribution,
            download: async () => {
                throw new Error('the server answered 404');
            },
        }),
    ).rejects.toThrow(`Node.js 0.0.1 could not be downloaded from ${distribution.url}: the server answered 404`);
    const empty = new Uint8Array([1, 2, 3]);
    const wrong = { ...distribution, sha256: createHash('sha256').update(empty).digest('hex') };
    await expect(installNode({ toolchainsDir, distribution: wrong, download: async () => empty, extract: async () => undefined })).rejects.toThrow(
        /archive has no node-v0.0.1-linux-x64\/bin\/node/,
    );
    expect(await fs.readdir(toolchainsDir)).toEqual([]);
});
