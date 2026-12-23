/**
 * SPDX-License-Identifier: MIT
 */
import { ConnectionHandler, ILogger, PreferenceContribution, RpcConnectionHandler } from '@theia/core';
import { ApplicationPackage } from '@theia/core/shared/@theia/application-package';
import { ContainerModule } from '@theia/core/shared/inversify';
import { IdentityProviderContribution } from '@yukibana/ide-ext/lib/node/identity-service';
import { AuthClient, cloudAuthPath, CloudService, cloudServicePath } from '../common/cloud-protocol';
import { ExamPreferenceSchema } from '../common/exam-preferences';
import { ExamStore, examStorePath } from '../common/exam-protocol';
import { OpenWorkspacesClient, openWorkspacesPath } from '../common/open-workspaces-protocol';
import { UpdateService, updateServicePath } from '../common/update-protocol';
import { CloudAccountLookup } from './cloud-account-lookup';
import { CloudAuthImpl } from './cloud-auth';
import { CloudClient } from './cloud-client';
import { CloudIdentityProvider } from './cloud-identity-provider';
import { CloudServiceImpl } from './cloud-service';
import { CloudSessionManager, DEFAULT_REGISTRY } from './cloud-session-manager';
import { devOverride, ExamSettingsOverride, RegistryUrl } from './dev-overrides';
import { ExamStoreImpl } from './exam-store';
import { OpenWorkspaces, OpenWorkspacesServerImpl } from './open-workspaces';
import { UpdateServiceImpl } from './update/update-service';

/**
 * The cloud extension's backend: the IDE's one session, the registry client, and the services the windows reach over
 * RPC.
 *
 * {@link CloudAuthImpl} and {@link OpenWorkspacesServerImpl} are made per connection, because each calls its own window
 * back, and are disposed when it closes; {@link CloudServiceImpl} and {@link UpdateServiceImpl} are one for all
 * windows, as is {@link ExamStoreImpl}. Also contributes the cloud account as the telemetry identity, and the exam
 * preferences.
 *
 * A development build (version `0.0.0-dev`) reads `YUKIBANA_REGISTRY` and `YUKIBANA_EXAM_SETTINGS` (see
 * `dev-overrides.ts`); a release ignores both.
 */
export default new ContainerModule(bind => {
    bind(RegistryUrl)
        .toDynamicValue(ctx => {
            const url = devOverride(process.env, 'YUKIBANA_REGISTRY', ctx.container.get(ApplicationPackage).pck.version);
            if (url !== undefined) {
                void ctx.container.get<ILogger>(ILogger).warn(`Development build: using the registry at ${url} (YUKIBANA_REGISTRY)`);
            }
            return url ?? DEFAULT_REGISTRY;
        })
        .inSingletonScope();
    bind(ExamSettingsOverride)
        .toDynamicValue(ctx => {
            const file = devOverride(process.env, 'YUKIBANA_EXAM_SETTINGS', ctx.container.get(ApplicationPackage).pck.version);
            if (file !== undefined) {
                void ctx.container.get<ILogger>(ILogger).warn(`Development build: reading exam settings from ${file} (YUKIBANA_EXAM_SETTINGS)`);
            }
            return file;
        })
        .inSingletonScope();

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

    bind(ExamStoreImpl).toSelf().inSingletonScope();
    bind(ExamStore).toService(ExamStoreImpl);
    bind(ConnectionHandler)
        .toDynamicValue(ctx => new RpcConnectionHandler(examStorePath, () => ctx.container.get(ExamStore)))
        .inSingletonScope();
    bind(PreferenceContribution).toConstantValue({ schema: ExamPreferenceSchema });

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
