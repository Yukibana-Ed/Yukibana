/**
 * SPDX-License-Identifier: MIT
 */
import { Emitter } from '@theia/core';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { inject, injectable } from '@theia/core/shared/inversify';
import { starterConfig } from '@yukibana/config/lib/derive';
import { DEFAULT_CONFIG, YukibanaConfig } from '../../common/yukibana-config';
import { WorkspaceMode } from '../../common/yukibana-workspace-mode-resolver';
import { YukibanaWorkspaceModeService } from '../yukibana-workspace-mode-service';
import { ReadOnlyPolicy } from './read-only-policy';
import { WorkspaceConfigSource, WorkspaceConfigState } from './workspace-config-source';

/**
 * The workspace's config: its `yukibana.json`, read on start, again whenever the file changes and, once the first config
 * is applied, whenever the workspace changes, and handed to {@link ReadOnlyPolicy} each time. A workspace change while
 * the first config is still loading is missed.
 *
 * Only the first workspace root's file is read. With no root, no file, or a file that cannot be read or is not valid
 * (logged as an error), the config is {@link DEFAULT_CONFIG} and nothing is read-only.
 *
 * Invariant: {@link config} is the config last applied, and {@link DEFAULT_CONFIG} before the first.
 */
@injectable()
export class ConfigProvider implements FrontendApplicationContribution {
    @inject(WorkspaceConfigSource) protected readonly workspaceConfigSource!: WorkspaceConfigSource;
    @inject(YukibanaWorkspaceModeService) protected readonly workspaceModeService!: YukibanaWorkspaceModeService;
    @inject(ReadOnlyPolicy) protected readonly readOnlyPolicy!: ReadOnlyPolicy;

    /** The emitter behind {@link onConfigChanged}. */
    private readonly onConfigChangeEmitter = new Emitter<YukibanaConfig>();
    /**
     * The event fired with the config each time one is applied: the first time, on every workspace change and on every
     * change to the file, even when the result is the same as before, and with {@link DEFAULT_CONFIG} when the file is
     * missing or not valid. A listener runs after {@link config} and {@link ReadOnlyPolicy} are updated.
     */
    readonly onConfigChanged = this.onConfigChangeEmitter.event;

    /** What {@link config} returns. */
    private _config: YukibanaConfig = DEFAULT_CONFIG;

    /** What {@link ready} returns, resolved by the first {@link update}. */
    protected readonly _ready = new Deferred<YukibanaConfig>();

    /**
     * The first config applied. It never rejects, and never resolves if {@link onStart} never runs.
     *
     * It is not updated by later reloads: a caller that must follow changes reads {@link config} and listens to
     * {@link onConfigChanged}.
     */
    get ready(): Promise<YukibanaConfig> {
        return this._ready.promise;
    }

    /** The config last applied; {@link DEFAULT_CONFIG} until {@link onStart} has applied one. */
    get config(): YukibanaConfig {
        return this._config;
    }

    initialize(): void {
        void Promise.all([this.workspaceConfigSource.ready, this.workspaceModeService.ready]).then(() => {
            this.update();
            this.workspaceConfigSource.onDidChange(() => this.update());
            this.workspaceModeService.onDidChangeMode(() => this.update());
        });
    }

    protected update(): void {
        const mode = this.workspaceModeService.mode;
        const state = this.workspaceConfigSource.state;
        const config = this.effectiveConfig(mode, state);
        this._config = config;
        this.readOnlyPolicy.update(mode === 'authoring' ? undefined : state.root, config.readOnly);
        this.onConfigChangeEmitter.fire(config);
        this._ready.resolve(config);
    }

    protected effectiveConfig(mode: WorkspaceMode, state: WorkspaceConfigState): YukibanaConfig {
        if (mode === 'authoring' || state.status !== 'loaded') {
            return DEFAULT_CONFIG;
        }
        return state.file.kind === 'teacher' ? starterConfig(state.file.config) : state.file.config;
    }

    async getHash(): Promise<string> {
        const json = JSON.stringify(this._config);
        const data = new TextEncoder().encode(json);
        const digest = await crypto.subtle.digest('SHA-1', data);
        return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    }
}
