/**
 * SPDX-License-Identifier: MIT
 */
import { expect, test } from 'vitest';
import { NODE_VERSION, nodeDistribution } from './node-distribution';

test('every platform Yukibana is released for has an archive, named and laid out as nodejs.org publishes it', () => {
    const linux = nodeDistribution('linux', 'x64');
    expect(linux).toEqual({
        version: NODE_VERSION,
        name: `node-v${NODE_VERSION}-linux-x64`,
        archive: `node-v${NODE_VERSION}-linux-x64.tar.gz`,
        url: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.gz`,
        sha256: 'eb6728e77c576a35162c122c45ccadf224d89ff00abc8dae46cc2897c6002d7c',
        binDir: 'bin',
        node: 'bin/node',
        npmCli: 'lib/node_modules/npm/bin/npm-cli.js',
    });
    for (const [platform, arch] of [
        ['linux', 'arm64'],
        ['darwin', 'x64'],
        ['darwin', 'arm64'],
    ]) {
        expect(nodeDistribution(platform, arch)?.archive).toBe(`node-v${NODE_VERSION}-${platform}-${arch}.tar.gz`);
    }
    const windows = nodeDistribution('win32', 'x64');
    expect(windows?.archive).toBe(`node-v${NODE_VERSION}-win-x64.zip`);
    expect(windows?.node).toBe('node.exe');
    expect(windows?.binDir).toBe('.');
    expect(windows?.npmCli).toBe('node_modules/npm/bin/npm-cli.js');
    expect(nodeDistribution('win32', 'arm64')?.sha256).toMatch(/^[0-9a-f]{64}$/);
});

test('a platform without an archive has none, and a mirror replaces nodejs.org', () => {
    expect(nodeDistribution('linux', 'ia32')).toBeUndefined();
    expect(nodeDistribution('aix', 'ppc64')).toBeUndefined();
    expect(nodeDistribution('linux', 'x64', 'https://mirror.example/node/')?.url).toBe(`https://mirror.example/node/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.gz`);
});
