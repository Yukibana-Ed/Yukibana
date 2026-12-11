/**
 * SPDX-License-Identifier: MIT
 */
import { FileUri } from '@theia/core/lib/common/file-uri';
import { inject, injectable } from '@theia/core/shared/inversify';
import { InstallOutcome, NodeToolchain, NodeToolchainClient, NodeToolchainServer } from '../common/node-toolchain-protocol';
import { NodeToolchainManager } from './node-toolchain-manager';
import { launcherFile, PageServer, startPageServer } from './page-server';

/**
 * {@link NodeToolchainServer} for one connection: the installs are the shared {@link NodeToolchainManager}'s, the
 * page servers this connection's, stopped by {@link dispose} when the connection closes.
 */
@injectable()
export class NodeToolchainServerImpl implements NodeToolchainServer {
    protected client: NodeToolchainClient | undefined;
    /** The page server of each project root, once starting. */
    protected readonly pages = new Map<string, Promise<PageServer>>();

    constructor(@inject(NodeToolchainManager) protected readonly manager: NodeToolchainManager) {}

    setClient(client: NodeToolchainClient | undefined): void {
        this.client = client;
    }

    getClient(): NodeToolchainClient | undefined {
        return this.client;
    }

    dispose(): void {
        for (const page of this.pages.values()) {
            page.then(
                s => s.process.kill(),
                () => undefined,
            );
        }
        this.pages.clear();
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

    async startPage(rootUri: string): Promise<string> {
        const root = FileUri.fsPath(rootUri);
        let page = this.pages.get(root);
        if (page === undefined) {
            page = this.serve(root);
            this.pages.set(root, page);
            const started = page;
            const forget = (): void => {
                if (this.pages.get(root) === started) {
                    this.pages.delete(root);
                }
            };
            started.then(s => s.process.once('exit', forget), forget);
        }
        return (await page).url;
    }

    async stopPage(rootUri: string): Promise<void> {
        const root = FileUri.fsPath(rootUri);
        const page = this.pages.get(root);
        this.pages.delete(root);
        if (page !== undefined) {
            (await page.catch(() => undefined))?.process.kill();
        }
    }

    protected async serve(root: string): Promise<PageServer> {
        const node = await this.manager.ensureNode(this.progress);
        this.progress('Starting the page…');
        return startPageServer({
            node: node.node,
            launcher: await launcherFile(await this.manager.toolchainsDir()),
            root,
            env: node.env,
            onOutput: text => this.client?.onOutput('page', text),
        });
    }

    protected readonly progress = (message: string): void => this.client?.onProgress(message);
}
