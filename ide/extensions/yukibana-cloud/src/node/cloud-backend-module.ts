/**
 * SPDX-License-Identifier: MIT
 */
import { ConnectionHandler, RpcConnectionHandler } from '@theia/core';
import { ContainerModule } from '@theia/core/shared/inversify';
import { IdentityProviderContribution } from '@yukibana/ide-ext/lib/node/identity-service';
import { AuthClient, cloudAuthPath, CloudService, cloudServicePath } from '../common/cloud-protocol';
import { OpenWorkspacesClient, openWorkspacesPath } from '../common/open-workspaces-protocol';
import { UpdateService, updateServicePath } from '../common/update-protocol';
import { CloudAccountLookup } from './cloud-account-lookup';
import { CloudAuthImpl } from './cloud-auth';
import { CloudClient } from './cloud-client';
import { CloudIdentityProvider } from './cloud-identity-provider';
import { CloudServiceImpl } from './cloud-service';
import { CloudSessionManager } from './cloud-session-manager';
import { OpenWorkspaces, OpenWorkspacesServerImpl } from './open-workspaces';
import { UpdateServiceImpl } from './update/update-service';

/**
 * The cloud extension's backend: the IDE's one session, the registry client, and the services the windows reach over
 * RPC.
 *
 * {@link CloudAuthImpl} and {@link OpenWorkspacesServerImpl} are made per connection, because each calls its own window
 * back, and are disposed when it closes; {@link CloudServiceImpl} and {@link UpdateServiceImpl} are one for all
 * windows. Also contributes the French strings and the cloud account as the telemetry identity.
 */
export default new ContainerModule(bind => {
    bind(CloudSessionManager).toSelf().inSingletonScope();
    bind(CloudAccountLookup).toSelf().inSingletonScope();

    bind(CloudAuthImpl).toSelf().inTransientScope();
    bind(ConnectionHandler)
        .toDynamicValue(
            ctx =>
                new RpcConnectionHandler<AuthClient>(cloudAuthPath, client => {
                    const server = ctx.container.get(CloudAuthImpl);
                    server.setClient(client);
                    client.onDidCloseConnection(() => server.dispose());
                    return server;
                }),
        )
        .inSingletonScope();

    bind(CloudServiceImpl).toSelf().inSingletonScope();
    bind(CloudService).toService(CloudServiceImpl);
    bind(ConnectionHandler)
        .toDynamicValue(ctx => new RpcConnectionHandler(cloudServicePath, () => ctx.container.get(CloudService)))
        .inSingletonScope();

    bind(CloudClient).toSelf().inSingletonScope();

    bind(UpdateServiceImpl).toSelf().inSingletonScope();
    bind(UpdateService).toService(UpdateServiceImpl);
    bind(ConnectionHandler)
        .toDynamicValue(ctx => new RpcConnectionHandler(updateServicePath, () => ctx.container.get(UpdateService)))
        .inSingletonScope();

    bind(OpenWorkspaces).toSelf().inSingletonScope();
    bind(OpenWorkspacesServerImpl).toSelf().inTransientScope();
    bind(ConnectionHandler)
        .toDynamicValue(
            ctx =>
                new RpcConnectionHandler<OpenWorkspacesClient>(openWorkspacesPath, client => {
                    const server = ctx.container.get(OpenWorkspacesServerImpl);
                    server.setClient(client);
                    client.onDidCloseConnection(() => server.dispose());
                    return server;
                }),
        )
        .inSingletonScope();

    bind(CloudIdentityProvider).toSelf().inSingletonScope();
    bind(IdentityProviderContribution).toService(CloudIdentityProvider);
});
