/**
 * SPDX-License-Identifier: MIT
 */
import { DisposableCollection, Emitter, ILogger, URI } from '@theia/core';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { CONFIG_FILE, SRC_CONFIG_FILE, StudentConfig, TeacherConfig } from '@yukibana/config';
import { loadStarterConfig, loadTeacherConfig } from '../../common/yukibana-config';

export type ConfigFile = { kind: 'starter'; config: StudentConfig } | { kind: 'teacher'; config: TeacherConfig };

export type WorkspaceConfigState =
    | { status: 'absent'; root: URI | undefined }
    | { status: 'invalid'; root: URI; uri: URI; text: string; error: string }
    | { status: 'loaded'; root: URI; uri: URI; text: string; file: ConfigFile };

/** The name of the config file, read from the first workspace root. */
export const STARTER_CONFIG_FILENAME = CONFIG_FILE;
export const TEACHER_CONFIG_FILENAME = SRC_CONFIG_FILE;

@injectable()
export class WorkspaceConfigSource implements FrontendApplicationContribution {
    @inject(WorkspaceService) protected readonly workspaceService!: WorkspaceService;
    @inject(FileService) protected readonly files!: FileService;
    @inject(ILogger) @named('yukibana:WorkspaceConfigSource') protected readonly logger!: ILogger;

    protected readonly onDidChangeEmitter = new Emitter<WorkspaceConfigState>();
    readonly onDidChange = this.onDidChangeEmitter.event;

    /** The watch on the current config file and the listener for its changes, disposed when the workspace changes. */
    protected readonly toDisposeOnWorkspaceChanged = new DisposableCollection();

    /**
     * The number of {@link reload}s begun. A reload, and the reads its watch starts, apply nothing once a later reload
     * has begun, so a read still in flight from a previous root cannot apply that root's globs over the current one.
     */
    private _generation = 0;

    /** What {@link ready} returns, resolved by the first {@link reload}. */
    protected readonly _ready = new Deferred<WorkspaceConfigState>();

    protected _state: WorkspaceConfigState = { status: 'absent', root: undefined };

    get ready(): Promise<WorkspaceConfigState> {
        return this._ready.promise;
    }

    get state(): WorkspaceConfigState {
        return this._state;
    }

    /**
     * Waits for the workspace, applies its config, and from then on reloads whenever the workspace changes; a workspace
     * change before the first config is applied is not followed.
     *
     * Resolves once the first config is applied. Rejects only if the file system fails when asked whether the file
     * exists; a file that cannot be read or parsed is logged and the default applied instead.
     */
    initialize(): void {
        this.workspaceService.onWorkspaceChanged(() => this.reload());
        void this.workspaceService.ready.then(() => this.reload());
    }

    /**
     * Stops watching the previous file, then applies the config of the current first root, and watches its file when
     * there is one.
     *
     * A change to the file re-reads it without waiting, so two quick changes may be applied in the order their reads
     * finish. A file created after this ran is not noticed until the workspace changes, since only an existing file is
     * watched.
     *
     * Reloads are not awaited by the workspace listener, so they may overlap; only the latest one begun applies anything
     * ({@link _generation}): an earlier one still waiting on the file system then resolves without applying or watching.
     */
    protected async reload(): Promise<void> {
        const generation = ++this._generation;
        const expired = () => generation !== this._generation;
        this.toDisposeOnWorkspaceChanged.dispose();
        const root = this.workspaceService.tryGetRoots()[0]?.resource;
        if (root === undefined) {
            this.fireChange({ status: 'absent', root: undefined });
            return;
        }
        if (expired()) {
            return;
        }

        const teacherConfigURI = root.resolve(TEACHER_CONFIG_FILENAME);
        const starterConfigURI = root.resolve(STARTER_CONFIG_FILENAME);
        const [teacherExists, starterExists] = await Promise.all([this.files.exists(teacherConfigURI), this.files.exists(starterConfigURI)]);
        if (expired()) {
            return;
        }
        if (teacherExists) {
            await this.loadAndWatchConfigFile(root, teacherConfigURI, expired, text => ({ kind: 'teacher', config: loadTeacherConfig(text) }));
        } else if (starterExists) {
            await this.loadAndWatchConfigFile(root, starterConfigURI, expired, text => ({ kind: 'starter', config: loadStarterConfig(text) }));
        } else {
            this.fireChange({ status: 'absent', root: root });
        }
    }

    protected fireChange(state: WorkspaceConfigState): void {
        this._state = state;
        this._ready.resolve(state);
        this.onDidChangeEmitter.fire(state);
    }

    protected async loadAndWatchConfigFile(root: URI, uri: URI, expired: () => boolean, parse: (text: string) => ConfigFile): Promise<void> {
        if (expired()) {
            return;
        }
        this.toDisposeOnWorkspaceChanged.push(this.files.watch(uri));
        this.toDisposeOnWorkspaceChanged.push(
            this.files.onDidFilesChange(e => {
                if (e.contains(uri)) {
                    void this.loadConfig(root, uri, expired, parse);
                }
            }),
        );
        await this.loadConfig(root, uri, expired, parse);
    }

    protected async loadConfig(root: URI, uri: URI, expired: () => boolean, parse: (text: string) => ConfigFile): Promise<void> {
        const { value } = await this.files.read(uri);
        try {
            if (!expired()) {
                const config = parse(value);
                this.fireChange({ status: 'loaded', root, uri, text: value, file: config });
            }
        } catch (e) {
            if (!expired()) {
                void this.logger.error(`Failed to load Yukibana configuration from '${uri.toString()}: ${e}`, e);
                this.fireChange({ status: 'invalid', root, uri, text: value, error: e });
            }
        }
    }
}
