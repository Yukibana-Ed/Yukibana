/**
 * SPDX-License-Identifier: MIT
 */
import '../../src/browser/style/index.css';

import { CommandContribution } from '@theia/core';
import { FrontendApplicationContribution, KeybindingContribution, RemoteConnectionProvider, ServiceConnectionProvider, WidgetFactory } from '@theia/core/lib/browser';
import { ContainerModule } from '@theia/core/shared/inversify';
import { ToolbarContribution } from '@theia/toolbar/lib/browser/toolbar-interfaces';
import { NodeToolchainServer, nodeToolchainPath } from '../common/node-toolchain-protocol';
import { NodeToolchainClientImpl } from './node-toolchain-client';
import { SketchPreviewWidget } from './sketch-preview-widget';
import { TypeScriptCommandContribution, TypeScriptRunToolbarButton, TypeScriptTestToolbarButton } from './typescript-commands';
import { TypeScriptProjectService } from './typescript-project-service';

/**
 * The TypeScript extension's frontend: {@link TypeScriptProjectService}, which prepares a TypeScript project when one
 * opens, its Run and Run Tests commands and toolbar buttons, the sketch Preview, and the RPC proxy to the backend's
 * {@link NodeToolchainServer} with {@link NodeToolchainClientImpl} as its client.
 */
export default new ContainerModule(bind => {
    bind(NodeToolchainClientImpl).toSelf().inSingletonScope();
    bind(NodeToolchainServer)
        .toDynamicValue(ctx => {
            const provider = ctx.container.get<ServiceConnectionProvider>(RemoteConnectionProvider);
            return provider.createProxy<NodeToolchainServer>(nodeToolchainPath, ctx.container.get(NodeToolchainClientImpl));
        })
        .inSingletonScope();

    bind(TypeScriptProjectService).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(TypeScriptProjectService);

    bind(TypeScriptCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(TypeScriptCommandContribution);
    bind(KeybindingContribution).toService(TypeScriptCommandContribution);

    bind(TypeScriptRunToolbarButton).toSelf().inSingletonScope();
    bind(ToolbarContribution).toService(TypeScriptRunToolbarButton);
    bind(TypeScriptTestToolbarButton).toSelf().inSingletonScope();
    bind(ToolbarContribution).toService(TypeScriptTestToolbarButton);

    bind(SketchPreviewWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(ctx => ({
            id: SketchPreviewWidget.ID,
            createWidget: () => ctx.container.get(SketchPreviewWidget),
        }))
        .inSingletonScope();
});
