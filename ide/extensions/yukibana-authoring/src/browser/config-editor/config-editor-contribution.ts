import { CommandContribution, MenuContribution, URI } from '@theia/core';
import { OpenHandler, WidgetFactory } from '@theia/core/lib/browser';
import { interfaces } from '@theia/core/shared/inversify';
import { PluginViewRegistry } from '@theia/plugin-ext/lib/main/browser/view/plugin-view-registry.js';
import { ConfigEditorMenuContribution } from './config-editor-menu-contribution';
import { ConfigEditorOpenHandler } from './config-editor-open-handler';
import { ConfigEditorServices } from './config-editor-services';
import { ConfigEditorWidget, ConfigEditorWidgetOptions } from './config-editor-widget';
import { CustomPluginViewRegistry } from './plugin-view-registry';

export function bindConfigEditorContribution(bind: interfaces.Bind, isBound: interfaces.IsBound, rebind: interfaces.Rebind): void {
    bind(CustomPluginViewRegistry).toSelf().inSingletonScope();
    if (isBound(PluginViewRegistry)) {
        rebind(PluginViewRegistry).toService(CustomPluginViewRegistry);
    } else {
        bind(PluginViewRegistry).toService(CustomPluginViewRegistry);
    }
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
}
