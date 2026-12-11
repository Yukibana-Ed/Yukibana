/**
 * SPDX-License-Identifier: MIT
 */
import { CommandRegistry, Emitter, ILogger, MessageService, nls, Progress, URI } from '@theia/core';
import { ApplicationShell, FrontendApplicationContribution, WidgetManager } from '@theia/core/lib/browser';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { DebugSessionManager } from '@theia/debug/lib/browser/debug-session-manager';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { TaskService } from '@theia/task/lib/browser/task-service';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { ConfigProvider } from '@yukibana/ide-ext/lib/browser/config/config-provider';
import { NodeToolchain, NodeToolchainServer } from '../common/node-toolchain-protocol';
import { isTypeScriptKind, TypeScriptKind } from '../common/typescript-kinds';
import { debugConfiguration, Launch, manifestOf, runLaunch, taskOf, testLaunch } from './launch-configurations';
import { NodeToolchainClientImpl } from './node-toolchain-client';
import { SketchPreviewWidget } from './sketch-preview-widget';

/**
 * A TypeScript project, as the student works on it: when a workspace whose `yukibana.json` is of a TypeScript kind
 * opens, Node.js is installed if it is not yet, then the project's packages, with a progress notification and npm's
 * output in the Node.js output channel; a failure says why and offers Retry. {@link run} and {@link test} do the same
 * first, so a `package.json` changed since is installed again, and then run what its scripts say, the program under
 * js-debug and the tests as a task, or serve the page into the {@link SketchPreviewWidget}, whose Stop, or closing it,
 * stops the server.
 *
 * What runs is the project's to say, not this class's: `package.json` (its `start` and `test` scripts, its `main`),
 * `vite.config.*` for a page, `tsconfig.json` for the editor, and `.vscode/launch.json` for more launches, so a
 * template of either kind needs no change to the IDE.
 *
 * Editing needs none of it: the IDE's TypeScript service carries its own TypeScript. Once a first install is done the
 * TypeScript server is restarted, so it sees the packages' types (`@types/node`, p5.js's) at once.
 */
@injectable()
export class TypeScriptProjectService implements FrontendApplicationContribution {
    protected readonly kindEmitter = new Emitter<TypeScriptKind | undefined>();
    /** Fires with {@link kind} whenever it may have changed. */
    readonly onDidChangeKind = this.kindEmitter.event;

    /** The Previews whose Stop and closing stop the sketch server they show. */
    protected readonly stoppedOnClose = new WeakSet<SketchPreviewWidget>();

    /** The preparation of the current project, once begun; forgotten when it fails or the project changes. */
    protected preparing: Promise<NodeToolchain> | undefined;

    constructor(
        @inject(ConfigProvider) protected readonly configProvider: ConfigProvider,
        @inject(WorkspaceService) protected readonly workspaceService: WorkspaceService,
        @inject(NodeToolchainServer) protected readonly server: NodeToolchainServer,
        @inject(NodeToolchainClientImpl) protected readonly client: NodeToolchainClientImpl,
        @inject(MessageService) protected readonly messages: MessageService,
        @inject(FileService) protected readonly files: FileService,
        @inject(DebugSessionManager) protected readonly debug: DebugSessionManager,
        @inject(TaskService) protected readonly tasks: TaskService,
        @inject(WidgetManager) protected readonly widgets: WidgetManager,
        @inject(ApplicationShell) protected readonly shell: ApplicationShell,
        @inject(CommandRegistry) protected readonly commands: CommandRegistry,
        @inject(ILogger) @named('yukibana:typescript') protected readonly logger: ILogger,
    ) {}

    /** The kind of the open project when it is a TypeScript one, else undefined. */
    get kind(): TypeScriptKind | undefined {
        const kind = this.configProvider.config.kind;
        return isTypeScriptKind(kind) && this.root !== undefined ? kind : undefined;
    }

    /** The first workspace root, whose `yukibana.json` the config is. */
    protected get root(): URI | undefined {
        return this.workspaceService.tryGetRoots()[0]?.resource;
    }

    /** The root and kind last acted on, so an edit to `yukibana.json` that changes neither prepares nothing again. */
    protected project = '';

    onStart(): void {
        // The first config may be applied before this runs, or after: either way it is acted on once.
        this.configProvider.onConfigChanged(() => this.projectMayHaveChanged());
        void this.configProvider.ready.then(() => this.projectMayHaveChanged());
    }

    /** Tells the listeners and prepares the project when the root or the kind changed. */
    protected projectMayHaveChanged(): void {
        const kind = this.kind;
        const project = kind === undefined ? '' : `${kind} ${this.root?.toString()}`;
        if (project === this.project) {
            return;
        }
        this.project = project;
        this.preparing = undefined;
        // The stylesheet hides Metals' run button, drawn greyed out in every project, beside this one's.
        document.body.classList.toggle('yukibana-typescript-project', kind !== undefined);
        this.kindEmitter.fire(kind);
        if (kind !== undefined) {
            void this.prepareWithRetry();
        }
    }

    /** {@link prepare}, telling the student when it fails, with a Retry that does it again. */
    protected async prepareWithRetry(): Promise<NodeToolchain | undefined> {
        try {
            return await this.prepare();
        } catch (e) {
            const retry = nls.localizeByDefault('Retry');
            const answer = await this.messages.error(e instanceof Error ? e.message : String(e), retry);
            return answer === retry ? this.prepareWithRetry() : undefined;
        }
    }

    /**
     * Returns Node.js once it and the project's packages are installed, showing progress while that takes. Calls while
     * one is running share it; a later call checks the packages again, which costs a hash of two files when they are
     * up to date.
     */
    prepare(): Promise<NodeToolchain> {
        if (this.preparing === undefined) {
            const preparing = this.doPrepare();
            this.preparing = preparing;
            const forget = (): void => {
                if (this.preparing === preparing) {
                    this.preparing = undefined;
                }
            };
            preparing.then(forget, forget);
        }
        return this.preparing;
    }

    protected async doPrepare(): Promise<NodeToolchain> {
        const root = this.root;
        if (root === undefined) {
            throw new Error(nls.localize('yukibana/typescript/noProject', 'No project is open.'));
        }
        // The notification shows once something is installed, not for the check that finds everything up to date.
        let progress: Promise<Progress> | undefined;
        const listener = this.client.onDidProgress(message => {
            progress ??= this.messages.showProgress({ text: nls.localize('yukibana/typescript/preparing', 'Preparing the TypeScript project') });
            void progress.then(p => p.report({ message }));
        });
        try {
            const toolchain = await this.server.ensureNode();
            const outcome = await this.server.installDependencies(root.toString());
            if (outcome === 'installed' && this.commands.getCommand('typescript.restartTsServer') !== undefined) {
                await this.commands.executeCommand('typescript.restartTsServer').catch(e => this.logger.warn('Could not restart the TypeScript server', e));
            }
            return toolchain;
        } catch (e) {
            this.client.channel('install').show({ preserveFocus: true });
            throw e;
        } finally {
            listener.dispose();
            void progress?.then(p => p.cancel());
        }
    }

    /**
     * Runs the project: a `typescript-node` program in the terminal, as its `package.json` says ({@link runLaunch}), or
     * a `typescript-p5` page in the Preview.
     */
    async run(): Promise<void> {
        const kind = this.kind;
        const root = this.root;
        if (kind === undefined || root === undefined) {
            return;
        }
        const toolchain = await this.prepareWithRetry();
        if (toolchain === undefined) {
            return;
        }
        if (kind === 'typescript-p5') {
            await this.showSketch(root);
            return;
        }
        const launch = runLaunch(manifestOf(await this.readText(root.resolve('package.json'))));
        if ('program' in launch && !(await this.files.exists(root.resolve(launch.program)))) {
            await this.messages.error(
                nls.localize(
                    'yukibana/typescript/noProgram',
                    'There is no {0} to run: Run starts the "start" script of package.json, else its "main", else src/main.ts.',
                    launch.program,
                ),
            );
            return;
        }
        await this.launch('Run', launch, toolchain, root);
    }

    /**
     * Runs the project's tests, as its `package.json` says ({@link testLaunch}), as a task in a terminal, without the
     * debugger ({@link taskOf} says why). A test is debugged as an npm script is in VS Code: Debug, the code lens above
     * the `scripts` of `package.json`, asks which script, `test` among them.
     */
    async test(): Promise<void> {
        const root = this.root;
        if (this.kind === undefined || root === undefined) {
            return;
        }
        const toolchain = await this.prepareWithRetry();
        if (toolchain === undefined) {
            return;
        }
        const launch = testLaunch(manifestOf(await this.readText(root.resolve('package.json'))));
        await this.tasks.runTask(taskOf(nls.localize('yukibana/typescript/testTask', 'Tests'), launch, toolchain, root.toString()));
    }

    protected async launch(name: string, launch: Launch, toolchain: NodeToolchain, root: URI): Promise<void> {
        await this.debug.start({ name, configuration: debugConfiguration(name, launch, toolchain), workspaceFolderUri: root.toString(), startedByUser: true });
    }

    /** Serves the sketch at `root` and shows it in the Preview, beside the editor, and its console in the Sketch channel. */
    protected async showSketch(root: URI): Promise<void> {
        let url: string;
        try {
            url = await this.server.startSketch(root.toString());
        } catch (e) {
            this.client.channel('sketch').show({ preserveFocus: true });
            await this.messages.error(e instanceof Error ? e.message : String(e));
            return;
        }
        this.client.channel('sketch').show({ preserveFocus: true });
        const preview = await this.widgets.getOrCreateWidget<SketchPreviewWidget>(SketchPreviewWidget.ID);
        if (!this.stoppedOnClose.has(preview)) {
            // Stop, and closing the Preview, stop the server; the next Run starts one again.
            this.stoppedOnClose.add(preview);
            const stop = (): void => {
                const current = this.root;
                if (current !== undefined) {
                    void this.server.stopSketch(current.toString());
                }
            };
            preview.onDidRequestStop(stop);
            preview.onDidDispose(stop);
        }
        if (!preview.isAttached) {
            await this.shell.addWidget(preview, { area: 'right' });
        }
        preview.showPage(url);
        await this.shell.revealWidget(preview.id);
    }

    protected async readText(uri: URI): Promise<string | undefined> {
        try {
            return (await this.files.read(uri)).value;
        } catch {
            return undefined;
        }
    }
}
