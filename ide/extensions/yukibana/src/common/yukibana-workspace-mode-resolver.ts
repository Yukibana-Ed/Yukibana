/**
 * SPDX-License-Identifier: MIT
 */
import { URI } from '@theia/core';
import { YukibanaConfig } from './yukibana-config';

export type WorkspaceMode = 'assigment' | 'authoring' | 'proctored' | 'none';

export const WorkspaceModeResolver = Symbol('WorkspaceModeResolver');
export interface WorkspaceModeResolver {
    readonly priority: number;
    resolve(ctx: { workspaceRoot?: URI; config: YukibanaConfig }): Promise<WorkspaceMode | undefined>;
}
