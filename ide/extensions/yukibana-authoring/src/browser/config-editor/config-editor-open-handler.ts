/**
 * SPDX-License-Identifier: MIT
 */
import { URI } from '@theia/core';
import { codicon, FrontendApplicationContribution, NavigatableWidgetOpenHandler, OpenWithService, WidgetOpenerOptions } from '@theia/core/lib/browser';
import { inject, injectable } from '@theia/core/shared/inversify';
import { SRC_CONFIG_FILE } from '@yukibana/config';
import { YukibanaWorkspaceModeService } from '@yukibana/ide-ext/lib/browser/yukibana-workspace-mode-service';
import { ConfigEditorWidget, ConfigEditorWidgetOptions } from './config-editor-widget';

/**
 * Opens `yukibana.source.json` in the form by default in authoring mode, and lists the form in
 * "Open With…", next to the text editor, which stays one pick away.
 */
@injectable()
export class ConfigEditorOpenHandler extends NavigatableWidgetOpenHandler<ConfigEditorWidget> implements FrontendApplicationContribution {
    @inject(YukibanaWorkspaceModeService) protected readonly workspaceMode!: YukibanaWorkspaceModeService;
    @inject(OpenWithService) protected readonly openWithService!: OpenWithService;

    readonly id = ConfigEditorWidget.ID;
    readonly label = ConfigEditorWidget.LABEL;

    onStart(): void {
        this.openWithService.registerHandler({
            id: this.id,
            label: this.label,
            providerName: 'Yukibana',
            iconClass: codicon('settings'),
            canHandle: uri => this.priority(uri),
            open: uri => this.open(uri),
        });
    }

    async canHandle(uri: URI): Promise<number> {
        return this.priority(uri);
    }

    /** Above the text editor (100) for the source config in authoring mode; 0 otherwise */
    protected priority(uri: URI): number {
        if (this.workspaceMode.mode !== 'authoring') {
            return 0;
        }
        return uri.path.base.toLowerCase() === SRC_CONFIG_FILE ? 500 : 0;
    }

    protected override createWidgetOptions(uri: URI, options?: WidgetOpenerOptions): ConfigEditorWidgetOptions {
        return {
            ...super.createWidgetOptions(uri, options),
        };
    }
}

