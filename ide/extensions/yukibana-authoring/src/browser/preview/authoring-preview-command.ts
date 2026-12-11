/**
 * SPDX-License-Identifier: MIT
 */
import { Command, CommandContribution, CommandRegistry, MenuContribution, MenuModelRegistry, MessageService, nls, URI } from '@theia/core';
import { codicon, CommonMenus } from '@theia/core/lib/browser';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { inject, injectable } from '@theia/core/shared/inversify';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileStat } from '@theia/filesystem/lib/common/files';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import type { Entry } from '@yukibana/client';
import { Plan, planStarter } from '@yukibana/client/starter';
import type { TreeOptions } from '@yukibana/client/tree';
import { WORKSPACE_MODE_CONTEXT_KEY, YukibanaWorkspaceModeService } from '@yukibana/ide-ext/lib/browser/yukibana-workspace-mode-service';
import { SymlinkService } from '@yukibana/ide-ext/lib/common/symlink-service';
import { AuthoringOpenPreviewDialog } from './authoring-open-preview-dialog';

const PREVIEW_COMMAND = Command.toLocalizedCommand(
    {
        id: 'yukibana.authoring.preview',
        label: 'Preview assignment...',
    },
    'yukibana/authoring/preview',
);

const OUTPUT_DIR = 'out';
const PREVIEW_DIR = 'preview';
const GITIGNORE = '.gitignore';
const PROJECT_UUID = '01a260a2-e1bc-703e-8b80-f26861db965d';

@injectable()
export class AuthoringPreviewCommandContribution implements CommandContribution, MenuContribution {
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(FileService) protected readonly files!: FileService;
    @inject(SymlinkService) protected readonly symlinks!: SymlinkService;
    @inject(MessageService) protected readonly messages!: MessageService;
    @inject(YukibanaWorkspaceModeService) protected readonly modeService!: YukibanaWorkspaceModeService;

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(PREVIEW_COMMAND, {
            execute: () => this.packAndPreview(),
            isEnabled: () => this.modeService.mode === 'authoring',
            isVisible: () => this.modeService.mode === 'authoring',
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerMenuAction(CommonMenus.FILE_OPEN, {
            commandId: PREVIEW_COMMAND.id,
            label: PREVIEW_COMMAND.label,
            when: `${WORKSPACE_MODE_CONTEXT_KEY} == authoring`,
            icon: codicon('preview'),
        });
    }

    protected async packAndPreview(): Promise<void> {
        const progress = await this.messages.showProgress({
            text: nls.localize('yukibana/authoring/openPreview/progress/title', 'Opening preview'),
        });

        const root: URI | undefined = this.workspace.tryGetRoots()[0]?.resource;
        if (root === undefined) {
            progress.cancel();
            await this.messages.error(nls.localize('yukibana/authoring/openPreview/progress/noRoot', 'No workspace root'));
            return;
        }
        const outputDir = root.resolve(OUTPUT_DIR);
        const previewDir = outputDir.resolve(PREVIEW_DIR);
        if (await this.files.exists(previewDir)) {
            progress.report({
                message: nls.localize('yukibana/authoring/openPreview/progress/deletingExisting', 'Deleting existing directory'),
            });
            await this.files.delete(previewDir, { recursive: true });
        }

        progress.report({
            message: nls.localize('yukibana/authoring/openPreview/progress/creatingDirectory', 'Creating output directory'),
        });
        await this.files.createFolder(outputDir);

        progress.report({
            message: nls.localize('yukibana/authoring/openPreview/progress/readingTree', 'Listing project files'),
        });

        let tree: Entry[];
        try {
            tree = await this.readTree(root);
        } catch (e) {
            progress.cancel();
            await this.messages.error(e instanceof Error ? e.message : String(e));
            return;
        }

        progress.report({
            message: nls.localize('yukibana/authoring/openPreview/progress/planning', 'Planning starter'),
        });
        // oxlint-disable-next-line unicorn/no-null
        const plan = planStarter(tree, PREVIEW_DIR, PROJECT_UUID, null);

        progress.report({
            message: nls.localize('yukibana/authoring/openPreview/progress/confirming', 'Confirming'),
        });
        const result = await new AuthoringOpenPreviewDialog(plan).open();

        if (result === undefined || result === 'cancel') {
            progress.cancel();
            return;
        }

        progress.report({
            message: nls.localize('yukibana/authoring/openPreview/progress/unpacking', 'Unpacking starter'),
        });
        await this.unpack(outputDir, plan);

        progress.report({
            message: nls.localize('yukibana/authoring/openPreview/progress/opening', 'Opening'),
        });
        const fileURI = await this.writeWorkspaceFile(root, outputDir, previewDir);
        await this.workspace.openWorkspace(fileURI, { preserveWindow: result === 'current-window' });
        progress.cancel();
    }

    protected async readTree(root: URI, options?: TreeOptions): Promise<Entry[]> {
        const rootStat = await this.files.resolve(root);
        if (!rootStat.isDirectory) {
            throw new Error(`${root.toString()} is not a directory`);
        }
        const out: Entry[] = [];
        await this.walk(root, rootStat, '', out, options);
        return out;
    }

    /** Lists the folder `folder` (an archive path, `''` for `root`) into `out`.
     *  Archive paths are built with `posix.join` as the walk goes down, rather
     *  than by turning a Windows path's backslashes round afterwards. */
    protected async walk(root: URI, stat: FileStat, folder: string, out: Entry[], options?: TreeOptions) {
        const here = root.resolve(folder);
        const entries = stat.children ?? [];
        entries.sort((a, b) => a.name.localeCompare(b.name));
        if (options?.gitignore !== undefined && entries.map(e => e.name).includes(GITIGNORE)) {
            const entry = entries.find(e => e.name === GITIGNORE)!;
            const content = await this.files.readFile(here.resolve(GITIGNORE));
            const text = content.value.toString();
            if (entry.isFile) {
                options.gitignore(folder, text);
            }
        }
        for (const entry of entries) {
            const full = here.resolve(entry.name);
            const relative = root.relative(full);
            if (relative === undefined) {
                continue;
            }
            const path = relative.toString();
            if (path === '.git') {
                continue;
            }
            const s = await this.files.resolve(full, { resolveMetadata: true });
            const mtime = Math.floor(s.mtime / 1000);
            const skipped = options?.skip?.(path, entry.isDirectory) ?? false;
            if (entry.isSymbolicLink) {
                const linkTarget = await this.symlinks.readLink(full.toString());
                out.push({
                    path,
                    type: 'symlink',
                    mode: 0o777,
                    mtime,
                    data: new Uint8Array(0),
                    linkTarget,
                });
            } else if (entry.isDirectory) {
                out.push({ path, type: 'dir', mode: 0o777, mtime, data: new Uint8Array(0) });
                if (!skipped) {
                    await this.walk(root, s, path, out, options);
                }
            } else if (entry.isFile) {
                const content = await this.files.readFile(full);
                out.push({
                    path,
                    type: 'file',
                    mode: 0o777,
                    mtime,
                    data: skipped && entry.name !== GITIGNORE ? new Uint8Array(0) : content.value.buffer,
                });
            }
        }
    }

    protected async unpack(output: URI, plan: Plan): Promise<void> {
        for (const entry of plan.entries) {
            const path = output.resolve(entry.path);
            switch (entry.type) {
                case 'dir':
                    await this.files.createFolder(path);
                    break;

                case 'file':
                    await this.files.writeFile(path, BinaryBuffer.wrap(entry.data), { mtime: entry.mtime });
                    break;

                case 'symlink':
                    if (entry.linkTarget !== undefined) {
                        await this.symlinks.writeLink(entry.linkTarget, entry.path);
                    }
                    break;

                default:
                    break;
            }
        }
    }

    protected async writeWorkspaceFile(root: URI, outputDir: URI, projectDir: URI): Promise<URI> {
        const fileURI = outputDir.resolve(`${PREVIEW_DIR}.theia-workspace`);
        await this.files.write(
            fileURI,
            JSON.stringify(
                {
                    folders: [{ path: projectDir.toString() }],
                    settings: {
                        'yukibana.authoring.preview.source': root.toString(),
                        'window.title': `[Preview] ${root.path.name}`,
                    },
                },
                // oxlint-disable-next-line unicorn/no-null
                null,
                2,
            ),
        );

        return fileURI;
    }
}
