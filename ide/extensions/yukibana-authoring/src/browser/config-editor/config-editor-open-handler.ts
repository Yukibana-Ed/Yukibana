/**
 * SPDX-License-Identifier: MIT
 */
import { URI } from '@theia/core';
import { NavigatableWidgetOpenHandler, WidgetOpenerOptions } from '@theia/core/lib/browser';
import { injectable } from '@theia/core/shared/inversify';
import { SRC_CONFIG_FILE } from '@yukibana/config';
import { ConfigEditorWidget, ConfigEditorWidgetOptions } from './config-editor-widget';

@injectable()
export class ConfigEditorOpenHandler extends NavigatableWidgetOpenHandler<ConfigEditorWidget> {
    readonly id = ConfigEditorWidget.ID;

    async canHandle(uri: URI): Promise<number> {
        return uri.path.base.toLowerCase() === SRC_CONFIG_FILE ? 500 : 0;
    }

    protected override createWidgetOptions(uri: URI, options?: WidgetOpenerOptions): ConfigEditorWidgetOptions {
        return {
            ...super.createWidgetOptions(uri, options),
        };
    }
}
