/**
 * SPDX-License-Identifier: MIT
 */
import { PreferenceService, URI } from '@theia/core';
import { inject, injectable } from '@theia/core/shared/inversify';
import { YukibanaConfig } from '@yukibana/ide-ext/lib/common/yukibana-config';
import { WorkspaceMode, WorkspaceModeResolver } from '@yukibana/ide-ext/lib/common/yukibana-workspace-mode-resolver';
import { AUTHORING_ENABLE_PREFERENCE_ID } from '../common/authoring-preference-contribution';

@injectable()
export class AuthoringWorkspaceModeResolver implements WorkspaceModeResolver {
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;

    readonly priority = 100;
    async resolve(_ctx: { workspaceRoot?: URI; config: YukibanaConfig }): Promise<WorkspaceMode | undefined> {
        const enabled = this.preferences.get<boolean>(AUTHORING_ENABLE_PREFERENCE_ID, false);
        return enabled ? 'authoring' : undefined;
    }
}
