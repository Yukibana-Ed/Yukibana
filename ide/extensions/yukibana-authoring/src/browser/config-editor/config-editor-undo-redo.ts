/**
 * SPDX-License-Identifier: MIT
 */
import { ApplicationShell } from '@theia/core/lib/browser';
import { UndoRedoHandler } from '@theia/core/lib/browser/undo-redo-handler';
import { inject, injectable } from '@theia/core/shared/inversify';
import { ConfigEditorWidget } from './config-editor-widget';

/** Input types whose text the browser's own undo edits */
const TEXT_INPUTS = new Set(['text', 'number', 'search', 'url', 'email', 'password']);

/**
 * Undo and redo while the form is the active editor: they act on the text model the form and
 * the text editor share, so a change made from the form is undone like a change typed in the text.
 *
 * Priority 2000: above the browser's own undo for inputs (1000), so a checkbox or a dropdown
 * doesn't swallow it, and below a focused text editor (10000). While the focus is in a text box
 * of the form, it lets the browser undo the typing that isn't written to the file yet.
 */
@injectable()
export class ConfigEditorUndoRedoHandler implements UndoRedoHandler<ConfigEditorWidget> {
    @inject(ApplicationShell) protected readonly shell!: ApplicationShell;

    readonly priority = 2000;

    select(): ConfigEditorWidget | undefined {
        const widget = this.shell.activeWidget;
        if (!(widget instanceof ConfigEditorWidget)) {
            return undefined;
        }
        const focused = document.activeElement;
        if (focused instanceof HTMLTextAreaElement || (focused instanceof HTMLInputElement && TEXT_INPUTS.has(focused.type))) {
            return undefined;
        }
        return widget;
    }

    undo(widget: ConfigEditorWidget): void {
        widget.undo();
    }

    redo(widget: ConfigEditorWidget): void {
        widget.redo();
    }
}
