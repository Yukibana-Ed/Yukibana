/**
 * SPDX-License-Identifier: MIT
 */
import { PreferenceContribution, PreferenceProxyFactory } from '@theia/core';
import { ContainerModule } from '@theia/core/shared/inversify';
import { AuthoringPreferences, AuthoringPreferencesSchema } from '../common/authoring-preference-contribution';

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
});
