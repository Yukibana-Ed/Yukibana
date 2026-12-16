/**
 * SPDX-License-Identifier: MIT
 */
import { Command, CommandContribution, CommandRegistry, MenuContribution, MenuModelRegistry } from '@theia/core';
import { codicon, CommonMenus } from '@theia/core/lib/browser';
import { inject, injectable } from '@theia/core/shared/inversify';
import { WORKSPACE_MODE_CONTEXT_KEY } from '@yukibana/ide-ext/lib/browser/yukibana-workspace-mode-service';
import { ConfigFileService } from './config-file-service';

export const ConfigEditorCommand: Command = Command.toLocalizedCommand(
    {
        id: 'yukibana.authoring.configEditor.open',
        label: 'Configure assignment',
    },
    'yukibana/authoring/configEditor/configure',
);

@injectable()
export class ConfigEditorMenuContribution implements MenuContribution, CommandContribution {
    @inject(ConfigFileService) protected readonly configFile!: ConfigFileService;

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand(ConfigEditorCommand, {
            // creates the file first when the folder has none
            execute: () => this.configFile.openOrCreate(),
        });
    }

    registerMenus(menus: MenuModelRegistry): void {
        // next to "Preview assignment...", which is in the same group
        menus.registerMenuAction(CommonMenus.FILE_OPEN, {
            commandId: ConfigEditorCommand.id,
            label: ConfigEditorCommand.label,
            when: `${WORKSPACE_MODE_CONTEXT_KEY} == authoring`,
            icon: codicon('settings'),
        });
    }
}
