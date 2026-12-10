/**
 * SPDX-License-Identifier: MIT
 */
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core';
import { ContainerModule } from '@theia/core/shared/inversify';
import { NodeToolchainClient, nodeToolchainPath } from '../common/node-toolchain-protocol';
import { NodeToolchainManager } from './node-toolchain-manager';
import { NodeToolchainServerImpl } from './node-toolchain-service';

/**
 * The TypeScript extension's backend: the shared {@link NodeToolchainManager}, and a {@link NodeToolchainServerImpl}
 * per connection at {@link nodeToolchainPath}, disposed (its sketch servers stopped) when the connection closes.
 */
export default new ContainerModule(bind => {
    bind(NodeToolchainManager).toSelf().inSingletonScope();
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
