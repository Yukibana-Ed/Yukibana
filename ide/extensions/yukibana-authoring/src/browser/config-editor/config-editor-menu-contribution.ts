/**
 * SPDX-License-Identifier: MIT
 */
import { Command, CommandContribution, CommandRegistry, MenuContribution, MenuModelRegistry } from '@theia/core';
import { codicon, CommonMenus, open, OpenerService } from '@theia/core/lib/browser';
import { inject, injectable } from '@theia/core/shared/inversify';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { SRC_CONFIG_FILE } from '@yukibana/config';
import { WORKSPACE_MODE_CONTEXT_KEY } from '@yukibana/ide-ext/lib/browser/yukibana-workspace-mode-service';

export const ConfigEditorCommand: Command = Command.toLocalizedCommand(
    {
        id: 'yukibana.authoring.configEditor.open',
        label: 'Open configuration editor',
    },
    'yukibana/authoring/configEditor/open',
);

@injectable()
export class ConfigEditorMenuContribution implements MenuContribution, CommandContribution {
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(OpenerService) protected readonly openerService!: OpenerService;

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(ConfigEditorCommand, {
            execute: async () => {
                const root = this.workspace.tryGetRoots()[0];
                if (root !== undefined) {
                    await open(this.openerService, root.resource.resolve(SRC_CONFIG_FILE));
                }
            },
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerMenuAction(CommonMenus.FILE_AUTOSAVE, {
            commandId: ConfigEditorCommand.id,
            label: ConfigEditorCommand.label,
            when: `${WORKSPACE_MODE_CONTEXT_KEY} == authoring`,
            icon: codicon('settings'),
        });
    }
}
