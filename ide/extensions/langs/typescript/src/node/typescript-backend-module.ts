/**
 * SPDX-License-Identifier: MIT
 */
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core';
import { BackendApplicationContribution } from '@theia/core/lib/node';
import { ContainerModule } from '@theia/core/shared/inversify';
import { NodeToolchainClient, nodeToolchainPath } from '../common/node-toolchain-protocol';
import { NodePathContribution } from './node-path-contribution';
import { NodeToolchainManager } from './node-toolchain-manager';
import { NodeToolchainServerImpl } from './node-toolchain-service';

/**
 * The TypeScript extension's backend: the shared {@link NodeToolchainManager}, and a {@link NodeToolchainServerImpl}
 * per connection at {@link nodeToolchainPath}, disposed (its sketch servers stopped) when the connection closes, and
 * the installed Node.js put on the `PATH` at start ({@link NodePathContribution}).
 */
export default new ContainerModule(bind => {
    bind(NodeToolchainManager).toSelf().inSingletonScope();
    bind(NodePathContribution).toSelf().inSingletonScope();
    bind(BackendApplicationContribution).toService(NodePathContribution);
    bind(NodeToolchainServerImpl).toSelf().inTransientScope();
    bind(ConnectionHandler)
        .toDynamicValue(
            ctx =>
                new RpcConnectionHandler<NodeToolchainClient>(nodeToolchainPath, client => {
                    const server = ctx.container.get(NodeToolchainServerImpl);
                    server.setClient(client);
                    client.onDidCloseConnection(() => server.dispose());
                    return server;
                }),
        )
        .inSingletonScope();
});
