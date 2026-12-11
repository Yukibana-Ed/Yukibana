/**
 * SPDX-License-Identifier: MIT
 */
import { PreferenceContribution, PreferenceProxyFactory } from '@theia/core';
import { ContainerModule } from '@theia/core/shared/inversify';
import { WorkspaceModeResolver } from '@yukibana/ide-ext/lib/common/yukibana-workspace-mode-resolver';
import { AuthoringPreferences, AuthoringPreferencesSchema } from '../common/authoring-preference-contribution';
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
});
