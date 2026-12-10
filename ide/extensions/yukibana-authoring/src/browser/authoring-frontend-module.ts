/**
 * SPDX-License-Identifier: MIT
 */
import { CommandContribution, PreferenceContribution, PreferenceProxyFactory } from '@theia/core';
import { ContainerModule } from '@theia/core/shared/inversify';
import { WorkspaceModeResolver } from '@yukibana/ide-ext/lib/common/yukibana-workspace-mode-resolver';
import { AuthoringPreferences, AuthoringPreferencesSchema } from '../common/authoring-preference-contribution';
import { AuthoringPreviewCommandContribution } from './authoring-preview-command';
import { AuthoringWorkspaceModeResolver } from './authoring-workspace-mode-resolver';

export default new ContainerModule(bind => {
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
    bind(CommandContribution).to(AuthoringPreviewCommandContribution);
});
