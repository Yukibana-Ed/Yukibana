/**
 * SPDX-License-Identifier: MIT
 */
import type { RpcServer } from '@theia/core';

/** The RPC path the backend serves {@link NodeToolchainServer} at. */
export const nodeToolchainPath = '/services/yukibana/node-toolchain';
/** The key {@link NodeToolchainServer} is bound under: the service in the backend, an RPC proxy to it in the frontend. */
export const NodeToolchainServer = Symbol('NodeToolchainServer');

/**
 * The Node.js the backend installed, as paths on the backend's machine, where programs and debuggers run. Its folder is
 * also first on the `PATH` the IDE's terminals, tasks and debuggers inherit, but a terminal's shell may put another
 * Node.js first from its own startup files (an nvm, a Homebrew), so what the IDE runs itself says {@link env} too.
 */
export interface NodeToolchain {
    /** The release: `24.22.1`. */
    readonly version: string;
    /** The `node` executable. */
    readonly node: string;
    /** npm's command-line script, run as `node <npmCli>`, so no platform's `npm` wrapper (`npm.cmd`) is in the way. */
    readonly npmCli: string;
    /**
     * What a program the IDE runs needs on top of the backend's environment: the `PATH`, with the folder of `node`,
     * `npm` and `npx` first, spelled as the backend spells it (`Path` on Windows, usually), so a script's `node` is
     * this one.
     */
    readonly env: Readonly<Record<string, string>>;
}

/** What {@link NodeToolchainServer.installDependencies} did. */
export type InstallOutcome = 'installed' | 'up-to-date' | 'no-manifest';

/** Where the backend's output goes: the frontend shows each in its own output channel. */
export type OutputSource = 'install' | 'sketch';

/** What the backend tells the frontend while it works. */
export interface NodeToolchainClient {
    /** A step begins, in a sentence for a progress notification ("Downloading Node.js 24.22.1…"). */
    onProgress(message: string): void;
    /** `text`, one or more whole lines, was written by npm (`install`) or by a sketch's server and page (`sketch`). */
    onOutput(source: OutputSource, text: string): void;
}

/**
 * Installs Node.js and a project's packages on the backend's machine, and serves p5.js sketches. One per connection:
 * the sketch servers it starts stop when the frontend that asked goes away. Installs are shared by every connection.
 *
 * Every method rejects with an error whose message is a sentence for the student.
 */
export interface NodeToolchainServer extends RpcServer<NodeToolchainClient> {
    /**
     * Returns the Node.js the IDE installed, downloading, checking and unpacking it the first time (about 30 MB). Two
     * calls at once share one download; a failed one is tried again by the next call.
     */
    ensureNode(): Promise<NodeToolchain>;
    /**
     * Installs the packages of the project at `rootUri` (a `file:` URI) with npm, `npm ci` from its `package-lock.json`
     * (then `npm install` if `package.json` asks for packages the lockfile does not have) or `npm install` without one,
     * unless what is installed was installed from the same `package.json`, lockfile and
     * Node.js: `up-to-date`. A project without a `package.json` needs nothing: `no-manifest`. Installs of one project
     * are never run at once.
     */
    installDependencies(rootUri: string): Promise<InstallOutcome>;
    /**
     * Serves the p5.js sketch at `rootUri` with the project's own Vite, on a free port of 127.0.0.1, and returns its
     * address. The page's console reaches {@link NodeToolchainClient.onOutput} as `sketch`. A sketch already served is
     * not started again: its address is returned, and Vite reloads the page as files change.
     */
    startSketch(rootUri: string): Promise<string>;
    /** Stops serving the sketch at `rootUri`, if it is served. */
    stopSketch(rootUri: string): Promise<void>;
}
