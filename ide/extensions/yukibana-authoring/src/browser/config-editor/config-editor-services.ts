/**
 * SPDX-License-Identifier: MIT
 */
import { nls, URI } from '@theia/core';
import { inject, injectable } from '@theia/core/shared/inversify';
import { FileDialogService } from '@theia/filesystem/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service.js';
import { FileStat } from '@theia/filesystem/lib/common/files.js';
import { PluginViewRegistry } from '@theia/plugin-ext/lib/main/browser/view/plugin-view-registry.js';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { matcher } from '@yukibana/client/lib/glob';
import { ControlServices } from './config-editor-controls';

@injectable()
export class ConfigEditorServices implements ControlServices {
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(FileService) protected readonly fileService!: FileService;
    @inject(FileDialogService) protected readonly fileDialog!: FileDialogService;
    @inject(PluginViewRegistry) protected readonly viewRegistry!: PluginViewRegistry;

    async matchGlob(pattern: string): Promise<URI[]> {
        const m = matcher([pattern]);
        const root: URI | undefined = this.workspace.tryGetRoots()[0]?.resource;
        if (root === undefined) {
            return [];
        }
        const files: URI[] = [];

        const walk = async (uri: URI) => {
            const stat = await this.fileService.resolve(uri);
            const relative = root.relative(stat.resource);
            if (stat.isFile && m(relative?.toString() ?? '')) {
                files.push(stat.resource);
            } else if (stat.isDirectory) {
                await Promise.all(stat.children?.map(s => walk(s.resource)) ?? []);
            }
        };

        await walk(root);
        return files;
    }

    async pickFile(): Promise<string | undefined> {
        const root: FileStat | undefined = this.workspace.tryGetRoots()[0];
        const file = await this.fileDialog.showOpenDialog(
            {
                title: nls.localize('yukibana/authoring/configEditor/pickFileTitle', 'Choose a file'),
            },
            root,
        );
        return file?.toString();
    }
    viewIds(kind: 'views' | 'containers'): { id: string; label: string }[] {
        // TODO
        return [];
    }
}
