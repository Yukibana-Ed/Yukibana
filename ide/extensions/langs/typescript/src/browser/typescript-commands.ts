/**
 * SPDX-License-Identifier: MIT
 */
import { Command, CommandContribution, CommandRegistry } from '@theia/core';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import * as React from '@theia/core/shared/react';
import { AbstractToolbarContribution } from '@theia/toolbar/lib/browser/abstract-toolbar-contribution';
import { TypeScriptProjectService } from './typescript-project-service';

export namespace TypeScriptCommands {
    export const RUN = Command.toLocalizedCommand(
        { id: 'yukibana.typescript.run', category: 'Yukibana', label: 'Run', iconClass: 'codicon codicon-play' },
        'yukibana/typescript/run',
    );
    export const TEST = Command.toLocalizedCommand(
        { id: 'yukibana.typescript.test', category: 'Yukibana', label: 'Run Tests', iconClass: 'codicon codicon-beaker' },
        'yukibana/typescript/test',
    );
}

/**
 * Run and Run Tests, enabled while the open project is of a TypeScript kind. They have no keybindings of their own: the
 * editor's keys do what they do in VS Code (Ctrl+Enter inserts a line below), and Run is the toolbar's button or the
 * command palette's.
 */
@injectable()
export class TypeScriptCommandContribution implements CommandContribution {
    constructor(@inject(TypeScriptProjectService) protected readonly project: TypeScriptProjectService) {}

    registerCommands(commands: CommandRegistry): void {
        const active = (): boolean => this.project.kind !== undefined;
        commands.registerCommand(TypeScriptCommands.RUN, { execute: () => this.project.run(), isEnabled: active, isVisible: active });
        commands.registerCommand(TypeScriptCommands.TEST, { execute: () => this.project.test(), isEnabled: active, isVisible: active });
    }
}

/**
 * A button of the main toolbar that is there only in a TypeScript project: an item of a plain command would be drawn,
 * greyed out, in every other project too. It draws nothing elsewhere, and its empty slot is hidden by the stylesheet.
 */
@injectable()
abstract class TypeScriptToolbarButton extends AbstractToolbarContribution {
    @inject(TypeScriptProjectService) protected readonly project: TypeScriptProjectService;

    protected abstract readonly command: Command;

    @postConstruct()
    protected init(): void {
        this.project.onDidChangeKind(() => this.didChangeEmitter.fire());
    }

    render(): React.ReactNode {
        if (this.project.kind === undefined) {
            return React.createElement('span', { className: 'yukibana-toolbar-empty' });
        }
        const title = `${this.command.label ?? this.command.id}${this.resolveKeybindingForCommand(this.command.id)}`;
        return React.createElement('div', {
            className: `${this.command.iconClass ?? ''} action-label enabled`,
            title,
            onClick: () => this.commandService.executeCommand(this.command.id),
        });
    }
}

/** The toolbar's Run button, `yukibana.typescript.run.toolbar` in the toolbar's defaults. */
@injectable()
export class TypeScriptRunToolbarButton extends TypeScriptToolbarButton {
    static readonly ID = 'yukibana.typescript.run.toolbar';
    readonly id = TypeScriptRunToolbarButton.ID;
    protected readonly command = TypeScriptCommands.RUN;
}

/** The toolbar's Run Tests button, `yukibana.typescript.test.toolbar` in the toolbar's defaults. */
@injectable()
export class TypeScriptTestToolbarButton extends TypeScriptToolbarButton {
    static readonly ID = 'yukibana.typescript.test.toolbar';
    readonly id = TypeScriptTestToolbarButton.ID;
    protected readonly command = TypeScriptCommands.TEST;
}
