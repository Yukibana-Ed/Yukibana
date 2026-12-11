/**
 * SPDX-License-Identifier: MIT
 */

/**
 * The Node.js release the IDE installs for TypeScript projects: the one the repository itself runs on (the root
 * `package.json`'s `devEngines`), an LTS line that runs TypeScript as it is (`node main.ts` removes the types) and finds
 * `*.test.ts` files with `node --test`.
 *
 * Moving to another release is a change to this file: the version, and the six SHA-256 sums from that release's
 * `SHASUMS256.txt` (https://nodejs.org/dist/v<version>/SHASUMS256.txt, signed by the Node.js releasers). An archive is
 * installed only if its bytes have the sum written here, so neither the mirror nor the network decides what runs.
 */
export const NODE_VERSION = '24.22.1';

/** The SHA-256 of each archive of {@link NODE_VERSION}, by `<platform>-<arch>`, as nodejs.org names them. */
const SHA256: Readonly<Record<string, string>> = {
    'darwin-arm64': '89c682593d76cd44233fa53b1563264e7de9cbb189cad169135c5b4fadfbc0a7',
    'darwin-x64': 'd132557e7ee2b85af08b0c8c34338e65c6430f2238d01f727728ef42dc83b035',
    'linux-arm64': '33c37be234ba8bee041961047b19160f4d7d0f164e8e246f78bdd10feff148b3',
    'linux-x64': 'eb6728e77c576a35162c122c45ccadf224d89ff00abc8dae46cc2897c6002d7c',
    'win-arm64': 'a0c807319fede24c4a0d8f84564c82a619bd313b16b10c007c383c2609e99171',
    'win-x64': 'd2046d28c2c3dcd211ac5145c0bf30e2047ef9dfb306693c8c6e2eccd8b95fa5',
};

/** Where Node.js releases are downloaded from unless told otherwise. */
export const NODE_MIRROR = 'https://nodejs.org/dist';

/** One archive of a Node.js release, and where its files are once it is unpacked. Paths use `/`. */
export interface NodeDistribution {
    /** The release, without a `v`: `24.22.1`. */
    readonly version: string;
    /** The archive's top folder, and the folder it is installed as: `node-v24.22.1-linux-x64`. */
    readonly name: string;
    /** The archive's file name: `node-v24.22.1-linux-x64.tar.gz`, or `.zip` on Windows. */
    readonly archive: string;
    /** Where the archive is downloaded from. */
    readonly url: string;
    /** The SHA-256 of the archive, in lowercase hexadecimal. */
    readonly sha256: string;
    /** The folder holding `node` and the `npm` and `npx` commands, relative to the installed folder. */
    readonly binDir: string;
    /** The `node` executable, relative to the installed folder. */
    readonly node: string;
    /** npm's command-line script, run as `node <npmCli>`, relative to the installed folder. */
    readonly npmCli: string;
}

/**
 * Returns the archive of {@link NODE_VERSION} for `platform` and `arch` (as Node.js's `process.platform` and
 * `process.arch` name them), from `mirror`; undefined on a platform Node.js publishes no archive of this release for
 * (32-bit systems, AIX, ...). Windows gets the `.zip`, every other platform the `.tar.gz`: both are what the system's own
 * `tar` unpacks (Windows 10 and later ship bsdtar, which reads zip).
 */
export function nodeDistribution(platform: string, arch: string, mirror: string = NODE_MIRROR): NodeDistribution | undefined {
    const os = platform === 'win32' ? 'win' : platform;
    const key = `${os}-${arch}`;
    const sha256 = SHA256[key];
    if (sha256 === undefined) {
        return undefined;
    }
    const name = `node-v${NODE_VERSION}-${key}`;
    const archive = `${name}.${os === 'win' ? 'zip' : 'tar.gz'}`;
    const windows = os === 'win';
    return {
        version: NODE_VERSION,
        name,
        archive,
        url: `${mirror.replace(/\/+$/, '')}/v${NODE_VERSION}/${archive}`,
        sha256,
        binDir: windows ? '.' : 'bin',
        node: windows ? 'node.exe' : 'bin/node',
        npmCli: windows ? 'node_modules/npm/bin/npm-cli.js' : 'lib/node_modules/npm/bin/npm-cli.js',
    };
}
