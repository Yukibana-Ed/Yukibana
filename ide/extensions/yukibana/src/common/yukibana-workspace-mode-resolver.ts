/**
 * SPDX-License-Identifier: MIT
 */
import { Event, URI } from '@theia/core';
import { WorkspaceConfigState } from '../browser/config/workspace-config-source';

export type WorkspaceMode = 'assigment' | 'authoring' | 'proctored' | 'none';

export const WorkspaceModeResolver = Symbol('WorkspaceModeResolver');
export interface WorkspaceModeResolver {
    readonly priority: number;
    /**
     * Fires when what this resolver answers may have changed for a reason other than the workspace or its
     * `yukibana.json` (which the mode service follows itself), such as live telemetry starting: the mode is resolved
     * again. Optional: a resolver that depends on nothing else needs none.
     */
    readonly onDidChange?: Event<void>;
    resolve(ctx: { workspaceRoot?: URI; configState: WorkspaceConfigState }): Promise<WorkspaceMode | undefined>;
}
