/**
 * SPDX-License-Identifier: MIT
 */
import { PreferenceContribution } from '@theia/core';
import { ContainerModule } from '@theia/core/shared/inversify';
import { AuthoringPreferencesSchema } from '../common/authoring-preference-contribution';

export default new ContainerModule(bind => {
    bind(PreferenceContribution).toConstantValue({
        schema: AuthoringPreferencesSchema,
    });
});
