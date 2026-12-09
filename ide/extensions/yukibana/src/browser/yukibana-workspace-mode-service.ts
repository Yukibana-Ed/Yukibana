/**
 * SPDX-License-Identifier: MIT
 */
import { ContributionProvider, Emitter, nls, URI } from '@theia/core';
import { FrontendApplication, FrontendApplicationContribution, StatusBar, StatusBarAlignment } from '@theia/core/lib/browser';
import { ContextKey, ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { YukibanaConfig } from '../common/yukibana-config';
import { WorkspaceMode, WorkspaceModeResolver } from '../common/yukibana-workspace-mode-resolver';
import { ConfigProvider } from './config/config-provider';

export const WORKSPACE_MODE_CONTEXT_KEY = 'yukibana.workspaceMode';

const MODE_NAMES: Record<Exclude<WorkspaceMode, 'none'>, string> = {
    assigment: 'Assignment',
    proctored: 'Proctored',
    authoring: 'Authoring',
};

@injectable()
export class YukibanaWorkspaceModeService implements FrontendApplicationContribution {
    @inject(ContributionProvider) @named(WorkspaceModeResolver) protected readonly resolvers!: ContributionProvider<WorkspaceModeResolver>;
    @inject(ConfigProvider) protected readonly configProvider!: ConfigProvider;
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(ContextKeyService) protected readonly contextKeyService!: ContextKeyService;
    @inject(StatusBar) protected readonly statusBar!: StatusBar;

    protected _mode: WorkspaceMode = 'none';

    protected readonly onDidChangeModeEmitter = new Emitter<WorkspaceMode>();
    readonly onDidChangeMode = this.onDidChangeModeEmitter.event;

    protected workspaceModeKey: ContextKey<WorkspaceMode>;

    initialize(): void {
        this.workspaceModeKey = this.contextKeyService.createKey<WorkspaceMode>(WORKSPACE_MODE_CONTEXT_KEY, 'none');
    }

    onStart(_app: FrontendApplication): void {
        void Promise.all([this.configProvider.ready, this.workspace.ready]).then(async () => {
            await this.updateMode();
            this.configProvider.onConfigChanged(() => this.updateMode());
            this.workspace.onWorkspaceChanged(() => this.updateMode());
        });
    }

    protected async updateMode(): Promise<void> {
        const resolvers = [...this.resolvers.getContributions()];
        resolvers.sort((a, b) => b.priority - a.priority);
        let mode: WorkspaceMode = this._mode;
        const config = this.configProvider.config;
        const workspaceRoot = this.workspace.tryGetRoots()[0]?.resource;
        for (const resolver of resolvers) {
            const resolved = await resolver.resolve({ workspaceRoot, config });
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

    async resolve(ctx: { workspaceRoot?: URI; config: YukibanaConfig }): Promise<WorkspaceMode | undefined> {
        if (ctx.workspaceRoot === undefined) {
            return 'none';
        }
        if (ctx.config.telemetry.liveTypingStats) {
            return 'proctored';
        }
        return 'assigment';
    }
}
