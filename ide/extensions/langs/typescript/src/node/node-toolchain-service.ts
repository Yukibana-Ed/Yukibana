/**
 * SPDX-License-Identifier: MIT
 */
import { FileUri } from '@theia/core/lib/common/file-uri';
import { inject, injectable } from '@theia/core/shared/inversify';
import { InstallOutcome, NodeToolchain, NodeToolchainClient, NodeToolchainServer } from '../common/node-toolchain-protocol';
import { NodeToolchainManager } from './node-toolchain-manager';
import { launcherFile, SketchServer, startSketchServer } from './sketch-server';

/**
 * {@link NodeToolchainServer} for one connection: the installs are the shared {@link NodeToolchainManager}'s, the
 * sketch servers this connection's, stopped by {@link dispose} when the connection closes.
 */
@injectable()
export class NodeToolchainServerImpl implements NodeToolchainServer {
    protected client: NodeToolchainClient | undefined;
    /** The sketch server of each project root, once starting. */
    protected readonly sketches = new Map<string, Promise<SketchServer>>();

    constructor(@inject(NodeToolchainManager) protected readonly manager: NodeToolchainManager) {}

    setClient(client: NodeToolchainClient | undefined): void {
        this.client = client;
    }

    getClient(): NodeToolchainClient | undefined {
        return this.client;
    }

    dispose(): void {
        for (const sketch of this.sketches.values()) {
            sketch.then(
                s => s.process.kill(),
                () => undefined,
            );
        }
        this.sketches.clear();
        this.client = undefined;
    }

    async ensureNode(): Promise<NodeToolchain> {
        const node = await this.manager.ensureNode(this.progress);
        const pathKey = Object.keys(node.env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
        return { version: node.distribution.version, node: node.node, npmCli: node.npmCli, env: { [pathKey]: node.env[pathKey] ?? '' } };
    }

    installDependencies(rootUri: string): Promise<InstallOutcome> {
        return this.manager.installDependencies(FileUri.fsPath(rootUri), this.progress, text => this.client?.onOutput('install', text));
    }

    async startSketch(rootUri: string): Promise<string> {
        const root = FileUri.fsPath(rootUri);
        let sketch = this.sketches.get(root);
        if (sketch === undefined) {
            sketch = this.serve(root);
            this.sketches.set(root, sketch);
            const started = sketch;
            const forget = (): void => {
                if (this.sketches.get(root) === started) {
                    this.sketches.delete(root);
                }
            };
            started.then(s => s.process.once('exit', forget), forget);
        }
        return (await sketch).url;
    }

    async stopSketch(rootUri: string): Promise<void> {
        const root = FileUri.fsPath(rootUri);
        const sketch = this.sketches.get(root);
        this.sketches.delete(root);
        if (sketch !== undefined) {
            (await sketch.catch(() => undefined))?.process.kill();
        }
    }

    protected async serve(root: string): Promise<SketchServer> {
        const node = await this.manager.ensureNode(this.progress);
        this.progress('Starting the sketch…');
        return startSketchServer({
            node: node.node,
            launcher: await launcherFile(await this.manager.toolchainsDir()),
            root,
            env: node.env,
            onOutput: text => this.client?.onOutput('sketch', text),
        });
    }

    protected readonly progress = (message: string): void => this.client?.onProgress(message);
}
