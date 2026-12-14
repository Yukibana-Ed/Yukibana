/**
 * SPDX-License-Identifier: MIT
 */
import { PreferenceService, URI } from '@theia/core';
import { inject, injectable } from '@theia/core/shared/inversify';
import { WorkspaceConfigState } from '@yukibana/ide-ext/lib/browser/config/workspace-config-source';
import { WorkspaceMode, WorkspaceModeResolver } from '@yukibana/ide-ext/lib/common/yukibana-workspace-mode-resolver';
import { AUTHORING_ENABLE_PREFERENCE_ID } from '../common/authoring-preference-contribution';

@injectable()
export class AuthoringWorkspaceModeResolver implements WorkspaceModeResolver {
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;

    readonly priority = 100;
    async resolve(ctx: { workspaceRoot?: URI; configState: WorkspaceConfigState }): Promise<WorkspaceMode | undefined> {
        const enabled = this.preferences.get<boolean>(AUTHORING_ENABLE_PREFERENCE_ID, false);
        const state = ctx.configState;
        return state.status === 'loaded' && state.file.kind === 'teacher' && enabled ? 'authoring' : undefined;
    }
}
