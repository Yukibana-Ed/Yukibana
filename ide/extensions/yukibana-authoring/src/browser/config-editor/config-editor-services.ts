/**
 * SPDX-License-Identifier: MIT
 */
import { nls, URI } from '@theia/core';
import { inject, injectable } from '@theia/core/shared/inversify';
import { FileDialogService } from '@theia/filesystem/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service.js';
import { FileStat } from '@theia/filesystem/lib/common/files.js';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { matcher } from '@yukibana/client/lib/glob';
import { YukibanaPluginViewCatalog } from '@yukibana/ide-ext/lib/browser/yukibana-plugin-view-registry';
import { ControlServices } from './controls/common';

@injectable()
export class ConfigEditorServices implements ControlServices {
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(FileService) protected readonly fileService!: FileService;
    @inject(FileDialogService) protected readonly fileDialog!: FileDialogService;
    @inject(YukibanaPluginViewCatalog) protected readonly viewCatalog!: YukibanaPluginViewCatalog;

    async matchGlob(pattern: string): Promise<string[]> {
        const m = matcher([pattern]);
        const root: URI | undefined = this.workspace.tryGetRoots()[0]?.resource;
        if (root === undefined) {
            return [];
        }
        const files: string[] = [];

        const walk = async (uri: URI) => {
            const stat = await this.fileService.resolve(uri);
            const relative = root.relative(stat.resource)?.toString();
            if (stat.isFile && relative !== undefined && m(relative)) {
                files.push(relative);
            } else if (stat.isDirectory) {
                await Promise.all(stat.children?.map(s => walk(s.resource)) ?? []);
            }
        };

        await walk(root);
        return files.sort();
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
}
