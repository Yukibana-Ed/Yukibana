/**
 * SPDX-License-Identifier: MIT
 */
import { BackendApplicationContribution } from '@theia/core/lib/node';
import { inject, injectable } from '@theia/core/shared/inversify';
import { NodeToolchainManager } from './node-toolchain-manager';

/** Puts the installed Node.js on the `PATH` when the backend starts, before anything inherits it ({@link NodeToolchainManager.putNodeOnPath}). */
@injectable()
export class NodePathContribution implements BackendApplicationContribution {
    constructor(@inject(NodeToolchainManager) protected readonly manager: NodeToolchainManager) {}

    initialize(): Promise<void> {
        return this.manager.putNodeOnPath();
    }
}
