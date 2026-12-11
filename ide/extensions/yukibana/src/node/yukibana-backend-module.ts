/**
 * SPDX-License-Identifier: MIT
 */
import { bindContributionProvider, ConnectionHandler, RpcConnectionHandler } from '@theia/core';
import { ContainerModule } from '@theia/core/shared/inversify';
import { SYMLINK_SERVICE_PATH, SymlinkService } from '../common/symlink-service';
import { YukibanaDefaultIdentityProvider } from '../node/yukibana-default-identity-provider';
import { IdentityProviderContribution, IdentityService } from './identity-service';
import { SymlinkServiceImpl } from './symlink-service-impl';

/**
 * The Yukibana extension's backend: the {@link IdentityProviderContribution} contribution point, the default identity
 * provider in it, and {@link IdentityService}, each a singleton.
 */
export default new ContainerModule(bind => {
    bindContributionProvider(bind, IdentityProviderContribution);
    bind(YukibanaDefaultIdentityProvider).toSelf().inSingletonScope();
    bind(IdentityProviderContribution).toService(YukibanaDefaultIdentityProvider);

    bind(IdentityService).toSelf().inSingletonScope();

    bind(SymlinkService).to(SymlinkServiceImpl).inSingletonScope();
    bind(ConnectionHandler)
        .toDynamicValue(ctx => new RpcConnectionHandler(SYMLINK_SERVICE_PATH, () => ctx.container.get(SymlinkService)))
        .inSingletonScope();
});
