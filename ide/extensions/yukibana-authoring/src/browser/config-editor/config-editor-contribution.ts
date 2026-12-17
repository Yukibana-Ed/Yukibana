import { CommandContribution, MenuContribution, URI } from '@theia/core';
import { FrontendApplicationContribution, OpenHandler, WidgetFactory } from '@theia/core/lib/browser';
import { UndoRedoHandler } from '@theia/core/lib/browser/undo-redo-handler';
import { interfaces } from '@theia/core/shared/inversify';
import { ConfigEditorMenuContribution } from './config-editor-menu-contribution';
import { ConfigEditorOpenHandler } from './config-editor-open-handler';
import { ConfigEditorServices } from './config-editor-services';
import { ConfigEditorUndoRedoHandler } from './config-editor-undo-redo';
import { ConfigEditorWidget, ConfigEditorWidgetOptions } from './config-editor-widget';
import { ConfigFileService } from './config-file-service';

export function bindConfigEditorContribution(bind: interfaces.Bind): void {
    bind(ConfigEditorServices).toSelf().inSingletonScope();

    bind(WidgetFactory).toDynamicValue(ctx => ({
        id: ConfigEditorWidget.ID,
        createWidget: async (options: ConfigEditorWidgetOptions) => {
            const child = ctx.container.createChild();
            child.bind(ConfigEditorWidget).toSelf();
            child.bind(ConfigEditorWidgetOptions).toConstantValue(options);
            const widget = child.get(ConfigEditorWidget);
            await widget.load(new URI(options.uri));
            return widget;
        },
    }));

    bind(ConfigEditorMenuContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(ConfigEditorMenuContribution);
    bind(MenuContribution).toService(ConfigEditorMenuContribution);

    bind(ConfigEditorOpenHandler).toSelf().inSingletonScope();
    bind(OpenHandler).toService(ConfigEditorOpenHandler);
    bind(FrontendApplicationContribution).toService(ConfigEditorOpenHandler);

    bind(ConfigFileService).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(ConfigFileService);

    bind(ConfigEditorUndoRedoHandler).toSelf().inSingletonScope();
    bind(UndoRedoHandler).toService(ConfigEditorUndoRedoHandler);
}
