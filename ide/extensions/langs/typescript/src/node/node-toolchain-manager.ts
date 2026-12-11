/**
 * SPDX-License-Identifier: MIT
 */
import { EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { RequestContext, RequestService } from '@theia/core/shared/@theia/request';
import { inject, injectable } from '@theia/core/shared/inversify';
import { spawn } from 'child_process';
import * as path from 'path';
import { nodeDistribution, NodeDistribution } from '../common/node-distribution';
import type { InstallOutcome } from '../common/node-toolchain-protocol';
import { installNode, messageOf, under } from './node-installer';
import { markUsed, removeUnused } from './toolchain-cleanup';
import { InstallCommand, installState, lockfileOutOfSync, npmInstallArgs, putFirstOnPath, toolchainEnv, writeStamp } from './npm-install';

/** An installed Node.js, as paths on this machine. */
export interface InstalledNode {
    readonly distribution: NodeDistribution;
    /** The release's folder. */
    readonly dir: string;
    /** The `node` executable. */
    readonly node: string;
    /** npm's script, run as `node <npmCli>`. */
    readonly npmCli: string;
    /** The environment a project's programs, npm and Vite run in (`toolchainEnv`). */
    readonly env: Record<string, string>;
}

/**
 * What every connection shares: the one Node.js install (in `<config dir>/toolchains`, `~/.yukibana/toolchains` for the
 * packaged IDE, so every project and every window uses the same; see {@link toolchainsDir}) and the installs of each project's packages, one at a
 * time per project.
 */
@injectable()
export class NodeToolchainManager {
    /** The install of Node.js, once begun; forgotten when it fails, so the next call tries again. */
    protected node: Promise<InstalledNode> | undefined;
    /** The package install running for each project root, until it settles. */
    protected readonly installs = new Map<string, Promise<InstallOutcome>>();

    constructor(
        @inject(RequestService) protected readonly requests: RequestService,
        @inject(EnvVariablesServer) protected readonly envVariables: EnvVariablesServer,
    ) {}

    /**
     * The folder toolchains are installed in, and the page launcher written to: `YUKIBANA_TOOLCHAINS_DIR` when it is
     * set (a lab's machines installed once for every account, a CI cache), else `toolchains` in the IDE's config folder.
     */
    async toolchainsDir(): Promise<string> {
        const configured = process.env['YUKIBANA_TOOLCHAINS_DIR'];
        if (configured !== undefined && configured !== '') {
            return configured;
        }
        return path.join(FileUri.fsPath(await this.envVariables.getConfigDirUri()), 'toolchains');
    }

    /** Returns the installed Node.js, installing it the first time; `onProgress` hears the steps of an install it starts. */
    ensureNode(onProgress: (message: string) => void): Promise<InstalledNode> {
        if (this.node === undefined) {
            const node = this.installNode(onProgress);
            this.node = node;
            node.catch(() => {
                if (this.node === node) {
                    this.node = undefined;
                }
            });
        }
        return this.node;
    }

    /** The Node.js release this IDE installs on this machine, or undefined where nodejs.org publishes none. */
    distribution(): NodeDistribution | undefined {
        return nodeDistribution(process.platform, process.arch);
    }

    /**
     * Puts the folder of the installed `node`, `npm` and `npx` first on the backend's own `PATH`, which every terminal,
     * task and debugger the IDE starts inherits: `npm test` typed in a terminal, an npm script run from `package.json`,
     * and a launch configuration of `.vscode/launch.json` that names no `runtimeExecutable` all find this Node.js, as
     * they would find the one on the `PATH` of VS Code. The folder is where the install will be, so it is put there
     * before Node.js is installed, at the backend's start, before any plugin host or terminal inherits the `PATH`;
     * what starts after the install finds it there.
     */
    async putNodeOnPath(): Promise<void> {
        const distribution = this.distribution();
        if (distribution !== undefined) {
            putFirstOnPath(process.env, under(path.join(await this.toolchainsDir(), distribution.name), distribution.binDir));
        }
    }

    protected async installNode(onProgress: (message: string) => void): Promise<InstalledNode> {
        const distribution = this.distribution();
        if (distribution === undefined) {
            throw new Error(`Node.js is not published for this system (${process.platform}, ${process.arch}), so TypeScript projects cannot run here.`);
        }
        const toolchainsDir = await this.toolchainsDir();
        const dir = await installNode({ toolchainsDir, distribution, download: url => this.download(url), onProgress });
        await markUsed(dir, 'release');
        // What earlier IDE versions installed, and no IDE has used for a while, goes; in the background, as nothing waits on it.
        void removeUnused(toolchainsDir, new Set([distribution.name]));
        return {
            distribution,
            dir,
            node: under(dir, distribution.node),
            npmCli: under(dir, distribution.npmCli),
            env: toolchainEnv(under(dir, distribution.binDir)),
        };
    }

    /** Returns the bytes at `url`, through the request service, which follows the IDE's and the system's proxy settings. */
    protected async download(url: string): Promise<Uint8Array> {
        const context = RequestContext.decompress(await this.requests.request({ url, followRedirects: 5, timeout: 10 * 60_000 }));
        if (!RequestContext.isSuccess(context)) {
            throw new Error(`the server answered ${context.res.statusCode ?? 'nothing'}`);
        }
        const buffer = context.buffer;
        return typeof buffer === 'string' ? new TextEncoder().encode(buffer) : buffer;
    }

    /**
     * Installs the packages of the project at `root` unless they are up to date, after the install already running for
     * it, if any; npm's output goes to `onOutput`. Rejects with the end of npm's output when npm fails.
     */
    installDependencies(root: string, onProgress: (message: string) => void, onOutput: (text: string) => void): Promise<InstallOutcome> {
        const previous = this.installs.get(root) ?? Promise.resolve<InstallOutcome>('up-to-date');
        const next = previous.catch(() => 'up-to-date' as const).then(() => this.doInstall(root, onProgress, onOutput));
        this.installs.set(root, next);
        const forget = (): void => {
            if (this.installs.get(root) === next) {
                this.installs.delete(root);
            }
        };
        next.then(forget, forget);
        return next;
    }

    protected async doInstall(root: string, onProgress: (message: string) => void, onOutput: (text: string) => void): Promise<InstallOutcome> {
        const node = await this.ensureNode(onProgress);
        const before = await installState(root, node.distribution.version);
        if (!before.manifest) {
            return 'no-manifest';
        }
        if (before.upToDate) {
            return 'up-to-date';
        }
        onProgress("Installing the project's packages…");
        let output = await this.npm(node, before.lockfile ? 'ci' : 'install', root, onOutput);
        if (output.code !== 0 && before.lockfile && lockfileOutOfSync(output.text)) {
            onOutput('package.json and package-lock.json disagree: npm install installs what package.json asks for, and updates the lockfile.\n');
            output = await this.npm(node, 'install', root, onOutput);
        }
        if (output.code !== 0) {
            const tail = output.text.trim().split('\n').slice(-12).join('\n');
            throw new Error(`npm could not install the project's packages (exit ${output.code}).\n${tail}`);
        }
        // `npm install` writes or updates the lockfile: the stamp is of what is there now.
        const after = await installState(root, node.distribution.version);
        await writeStamp(root, after.stamp);
        return 'installed';
    }

    /** Runs `npm <command>` in `root`, telling `onOutput` the command and then what npm prints. */
    protected npm(node: InstalledNode, command: InstallCommand, root: string, onOutput: (text: string) => void): Promise<{ code: number; text: string }> {
        const args = npmInstallArgs(node.npmCli, command);
        onOutput(`> npm ${args.slice(1).join(' ')}\n`);
        return run(node.node, args, root, node.env, onOutput);
    }
}

/** Runs `command` with `args` in `cwd`, passing its output on as it comes; resolves with its exit code and all its output. */
function run(command: string, args: string[], cwd: string, env: Record<string, string>, onOutput: (text: string) => void): Promise<{ code: number; text: string }> {
    return new Promise(resolve => {
        let text = '';
        const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        const take = (chunk: Buffer): void => {
            text += chunk.toString();
            onOutput(chunk.toString());
        };
        child.stdout.on('data', take);
        child.stderr.on('data', take);
        child.on('error', e => resolve({ code: -1, text: `${text}\n${messageOf(e)}` }));
        child.on('close', code => resolve({ code: code ?? -1, text }));
    });
}
