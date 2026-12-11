/**
 * SPDX-License-Identifier: MIT
 */
import { URI } from '@theia/core';
import { WorkspaceConfigState } from '../browser/config/workspace-config-source';

export type WorkspaceMode = 'assigment' | 'authoring' | 'proctored' | 'none';

export const WorkspaceModeResolver = Symbol('WorkspaceModeResolver');
export interface WorkspaceModeResolver {
    readonly priority: number;
    resolve(ctx: { workspaceRoot?: URI; configState: WorkspaceConfigState }): Promise<WorkspaceMode | undefined>;
}
