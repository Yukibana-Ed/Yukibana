/**
 * SPDX-License-Identifier: MIT
 */
import { Disposable, Emitter, nls, URI } from '@theia/core';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { FileDialogService } from '@theia/filesystem/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service.js';
import { FileStat } from '@theia/filesystem/lib/common/files.js';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { matcher } from '@yukibana/client/lib/glob';
import type { TeacherConfig } from '@yukibana/config/common';
import { YukibanaPluginViewCatalog } from '@yukibana/ide-ext/lib/browser/yukibana-plugin-view-registry';
import { ControlServices } from './controls/common';
import { diskProblems, MANIFEST_FILES } from './form/disk-checks';
import { ConfigProblem } from './form/problems';

/**
 * Folders never walked when listing the workspace: the history, the IDE's state, and what package
 * managers and builds leave behind (`target` for both kinds). They are big, and no archive carries
 * them, so nothing in them can count as matching a setting anyway.
 */
const SKIPPED_DIRS = new Set(['.git', '.theia', 'node_modules', 'target']);

@injectable()
export class ConfigEditorServices implements ControlServices {
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(FileService) protected readonly fileService!: FileService;
    @inject(FileDialogService) protected readonly fileDialog!: FileDialogService;
    @inject(YukibanaPluginViewCatalog) protected readonly viewCatalog!: YukibanaPluginViewCatalog;

    protected readonly onFilesChangedEmitter = new Emitter<void>();
    /** The workspace's files, listed once and dropped when a file is added, deleted or changed */
    protected files: Promise<string[]> | undefined;

    @postConstruct()
    protected init(): void {
        // batched: a build or a checkout changes many files at once
        let timer: ReturnType<typeof setTimeout> | undefined;
        const changed = (): void => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                this.files = undefined;
                this.onFilesChangedEmitter.fire();
            }, 500);
        };
        this.fileService.onDidFilesChange(event => {
            const root = this.root();
            if (root && event.changes.some(change => root.isEqualOrParent(change.resource))) {
                changed();
            }
        });
    }

    onFilesChanged(listener: () => void): Disposable {
        return this.onFilesChangedEmitter.event(listener);
    }

    protected root(): URI | undefined {
        return this.workspace.tryGetRoots()[0]?.resource;
    }

    /** Every file of the workspace as a path relative to its root, sorted, except under `SKIPPED_DIRS` */
    workspaceFiles(): Promise<string[]> {
        this.files ??= this.listFiles();
        return this.files;
    }

    protected async listFiles(): Promise<string[]> {
        const root = this.root();
        if (root === undefined) {
            return [];
        }
        const files: string[] = [];
        const walk = async (uri: URI): Promise<void> => {
            const stat = await this.fileService.resolve(uri);
            const relative = root.relative(stat.resource)?.toString();
            if (stat.isFile && relative !== undefined) {
                files.push(relative);
            } else if (stat.isDirectory && !SKIPPED_DIRS.has(stat.name)) {
                await Promise.all(stat.children?.map(child => walk(child.resource)) ?? []);
            }
        };
        try {
            await walk(root);
        } catch {
            // a folder deleted mid-walk: the next change event lists again
        }
        return files.sort();
    }

    async matchGlob(pattern: string): Promise<string[]> {
        const matches = matcher([pattern]);
        return (await this.workspaceFiles()).filter(file => matches(file));
    }

    async pickFile(): Promise<string | undefined> {
        const root: FileStat | undefined = this.workspace.tryGetRoots()[0];
        const file = await this.fileDialog.showOpenDialog(
            {
                title: nls.localize('yukibana/authoring/configEditor/pickFileTitle', 'Choose a file'),
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
            },
            root,
        );
        // only files inside the workspace, as a path relative to its root
        return file && root ? root.resource.relative(file)?.toString() : undefined;
    }

    viewIds(kind: 'views' | 'containers'): { id: string; label: string }[] {
        switch (kind) {
            case 'views':
                return this.viewCatalog.listViews().map(view => ({ id: view.id, label: view.name }));
            case 'containers':
                return this.viewCatalog.listContainers().map(container => ({ id: container.id, label: container.title }));
        }
    }

    /** The checks of `diskProblems`, on the workspace's files and manifests */
    async checkDisk(config: TeacherConfig): Promise<ConfigProblem[]> {
        const root = this.root();
        if (root === undefined) {
            return [];
        }
        const files = await this.workspaceFiles();
        const manifests = new Map<string, string>();
        await Promise.all(
            MANIFEST_FILES.filter(name => files.includes(name)).map(async name => {
                try {
                    manifests.set(name, (await this.fileService.read(root.resolve(name))).value);
                } catch {
                    // unreadable: reported as missing
                }
            }),
        );
        return diskProblems(config, files, path => manifests.get(path));
    }
}
