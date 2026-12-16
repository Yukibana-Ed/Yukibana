/**
 * SPDX-License-Identifier: MIT
 */
import '../../src/browser/style/index.css';

import { CommandContribution, MenuContribution, PreferenceContribution, PreferenceProxyFactory } from '@theia/core';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { ColorContribution } from '@theia/core/lib/browser/color-application-contribution';
import { ContainerModule } from '@theia/core/shared/inversify';
import { WorkspaceModeResolver } from '@yukibana/ide-ext/lib/common/yukibana-workspace-mode-resolver';
import { AuthoringPreferences, AuthoringPreferencesSchema } from '../common/authoring-preference-contribution';
import { AuthoringWorkspaceModeResolver } from './authoring-workspace-mode-resolver';
import { bindConfigEditorContribution } from './config-editor/config-editor-contribution';
import { AuthoringPreviewCommandContribution } from './preview/authoring-preview-command';
import { AuthoringPreviewIndicator } from './preview/authoring-preview-indicator';

export default new ContainerModule((bind, _, isBound, rebind) => {
    bind(AuthoringPreferences)
        .toDynamicValue(ctx => {
            const factory = ctx.container.get<PreferenceProxyFactory>(PreferenceProxyFactory);
            return factory(AuthoringPreferencesSchema);
        })
        .inSingletonScope();
    bind(PreferenceContribution).toConstantValue({
        schema: AuthoringPreferencesSchema,
    });

    bind(WorkspaceModeResolver).to(AuthoringWorkspaceModeResolver).inSingletonScope();
    bind(AuthoringPreviewCommandContribution).toSelf().inSingletonScope();
    bind(CommandContribution).toService(AuthoringPreviewCommandContribution);
    bind(MenuContribution).toService(AuthoringPreviewCommandContribution);

    bind(AuthoringPreviewIndicator).toSelf().inSingletonScope();
    bind(ColorContribution).toService(AuthoringPreviewIndicator);
    bind(FrontendApplicationContribution).toService(AuthoringPreviewIndicator);

    bindConfigEditorContribution(bind, isBound, rebind);
});
