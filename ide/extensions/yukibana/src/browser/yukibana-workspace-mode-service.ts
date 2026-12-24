/**
 * SPDX-License-Identifier: MIT
 */
import { ContributionProvider, Emitter, nls, URI } from '@theia/core';
import { FrontendApplicationContribution, StatusBar, StatusBarAlignment } from '@theia/core/lib/browser';
import { ContextKey, ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { WorkspaceMode, WorkspaceModeResolver } from '../common/yukibana-workspace-mode-resolver';
import { WorkspaceConfigSource, WorkspaceConfigState } from './config/workspace-config-source';

export const WORKSPACE_MODE_CONTEXT_KEY = 'yukibana.workspaceMode';

const MODE_NAMES: Record<Exclude<WorkspaceMode, 'none'>, string> = {
    assigment: 'Assignment',
    proctored: 'Proctored',
    authoring: 'Authoring',
};

@injectable()
export class YukibanaWorkspaceModeService implements FrontendApplicationContribution {
    @inject(ContributionProvider) @named(WorkspaceModeResolver) protected readonly resolvers!: ContributionProvider<WorkspaceModeResolver>;
    @inject(WorkspaceConfigSource) protected readonly workspaceConfigSource!: WorkspaceConfigSource;
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(ContextKeyService) protected readonly contextKeyService!: ContextKeyService;
    @inject(StatusBar) protected readonly statusBar!: StatusBar;

    protected _mode: WorkspaceMode = 'none';

    protected readonly onDidChangeModeEmitter = new Emitter<WorkspaceMode>();
    readonly onDidChangeMode = this.onDidChangeModeEmitter.event;

    protected readonly _ready = new Deferred<WorkspaceMode>();

    protected workspaceModeKey: ContextKey<WorkspaceMode>;

    initialize(): void {
        this.workspaceModeKey = this.contextKeyService.createKey<WorkspaceMode>(WORKSPACE_MODE_CONTEXT_KEY, 'none');
        void Promise.all([this.workspaceConfigSource.ready, this.workspace.ready]).then(async () => {
            await this.updateMode();
            this.workspaceConfigSource.onDidChange(() => this.updateMode());
            this.workspace.onWorkspaceChanged(() => this.updateMode());
            for (const resolver of this.resolvers.getContributions()) {
                resolver.onDidChange?.(() => this.updateMode());
            }
        });
    }

    get ready(): Promise<WorkspaceMode> {
        return this._ready.promise;
    }

    get mode(): WorkspaceMode {
        return this._mode;
    }

    protected async updateMode(): Promise<void> {
        const resolvers = [...this.resolvers.getContributions()];
        resolvers.sort((a, b) => b.priority - a.priority);
        let mode: WorkspaceMode = this._mode;
        const configState = this.workspaceConfigSource.state;
        const workspaceRoot = this.workspace.tryGetRoots()[0]?.resource;
        for (const resolver of resolvers) {
            const resolved = await resolver.resolve({ workspaceRoot, configState });
            if (resolved !== undefined) {
                mode = resolved;
                break;
            }
        }
        if (mode !== this._mode) {
            this._mode = mode;
            this.workspaceModeKey.set(mode);
            this.onDidChangeModeEmitter.fire(mode);
        }
        this.setStatusBarElement();
        this._ready.resolve(mode);
    }

    protected setStatusBarElement(): void {
        if (this._mode === 'none') {
            void this.statusBar.removeElement('workspace-mode-status');
        } else {
            void this.statusBar.setElement('workspace-mode-status', {
                text: nls.localize(`yukibana/workspaceMode/${this._mode}`, MODE_NAMES[this._mode]),
                alignment: StatusBarAlignment.LEFT,
                priority: 10,
            });
        }
    }
}

@injectable()
export class DefaultWorkspaceModeResolver implements WorkspaceModeResolver {
    readonly priority = 0;

    async resolve(ctx: { workspaceRoot?: URI; configState: WorkspaceConfigState }): Promise<WorkspaceMode | undefined> {
        if (ctx.workspaceRoot === undefined) {
            return 'none';
        }
        if (ctx.configState.status !== 'loaded') {
            return 'none';
        }
        return 'assigment';
    }
}
