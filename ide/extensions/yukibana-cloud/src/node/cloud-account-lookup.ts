/**
 * SPDX-License-Identifier: MIT
 */
import { ILogger } from '@theia/core';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { CloudAccount } from '../common/cloud-protocol';
import { CloudClient, isRefused } from './cloud-client';
import { CloudSessionManager } from './cloud-session-manager';

@injectable()
export class CloudAccountLookup {
    /** The IDE's one session, shared by every window. */
    @inject(CloudSessionManager) protected readonly service!: CloudSessionManager;
    /** The registry, asked as whoever the session is for. */
    @inject(CloudClient) protected readonly cloudClient!: CloudClient;
    @inject(ILogger) @named('yukibana:CloudAuth') protected readonly logger!: ILogger;

    /**
     * Returns the account the registry knows the session as; see {@link CloudAuth.whoAmI}.
     *
     * Asks the registry only when a session is kept, so being logged out costs no request.
     */
    async whoAmI(): Promise<CloudAccount | undefined> {
        if (!(await this.service.isLoggedIn())) {
            return undefined;
        }
        try {
            return await this.cloudClient.me();
        } catch (e) {
            if (isRefused(e)) {
                // A session that can no longer be used would otherwise block logging in again
                void this.logger.info(`Forgetting a session the registry no longer accepts: ${e.message}`);
                await this.service.forget();
                return undefined;
            }
            throw e;
        }
    }
}
