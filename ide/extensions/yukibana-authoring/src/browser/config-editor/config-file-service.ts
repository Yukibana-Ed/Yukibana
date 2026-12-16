/**
 * SPDX-License-Identifier: MIT
 */
import { MessageService, nls, PreferenceService, URI } from '@theia/core';
import { FrontendApplicationContribution, open, OpenerService } from '@theia/core/lib/browser';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { inject, injectable } from '@theia/core/shared/inversify';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { CONFIG_FILE, SRC_CONFIG_FILE } from '@yukibana/config';
import { YukibanaWorkspaceModeService } from '@yukibana/ide-ext/lib/browser/yukibana-workspace-mode-service';
import { AUTHORING_ENABLE_PREFERENCE_ID } from '../../common/authoring-preference-contribution';
import { ConfigEditorOpenHandler } from './config-editor-open-handler';
import { addSchemaAndVersion } from './form/canonical';

/** Storage key of "don't ask again", per workspace root */
const NO_OFFER_KEY = 'yukibana.authoring.configEditor.noCreateOffer';

/**
 * Finds, creates and opens the workspace's `yukibana.source.json`, and offers to create it
 * when authoring is on and the folder has none.
 *
 * Authoring mode needs a teacher config to exist, so a folder without one is never in
 * authoring mode: the offer goes by the authoring preference and the files instead.
 */
@injectable()
export class ConfigFileService implements FrontendApplicationContribution {
    @inject(WorkspaceService) protected readonly workspace!: WorkspaceService;
    @inject(FileService) protected readonly fileService!: FileService;
    @inject(OpenerService) protected readonly openerService!: OpenerService;
    @inject(MessageService) protected readonly messages!: MessageService;
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;
    @inject(StorageService) protected readonly storage!: StorageService;
    @inject(YukibanaWorkspaceModeService) protected readonly workspaceMode!: YukibanaWorkspaceModeService;
    @inject(ConfigEditorOpenHandler) protected readonly openHandler!: ConfigEditorOpenHandler;

    onStart(): void {
        void this.offerToCreate();
    }

    /** The workspace's source config, whether or not it exists; undefined without a workspace */
    configUri(): URI | undefined {
        return this.workspace.tryGetRoots()[0]?.resource.resolve(SRC_CONFIG_FILE);
    }

    /** Opens the source config in the form, after creating it if the folder has none */
    async openOrCreate(): Promise<void> {
        const uri = this.configUri();
        if (uri === undefined) {
            await this.messages.warn(nls.localize('yukibana/authoring/configEditor/noWorkspace', 'Open a project folder first.'));
            return;
        }
        if (!(await this.fileService.exists(uri))) {
            await this.create(uri);
            // authoring mode follows only once the new config is loaded: open the form directly
            await this.openHandler.open(uri);
            return;
        }
        await open(this.openerService, uri);
    }

    /** Writes a config with only `$schema` and `version`: every other setting is at its default until set */
    protected async create(uri: URI): Promise<void> {
        await this.fileService.create(uri, addSchemaAndVersion('{}') ?? '{}\n');
    }

    protected async offerToCreate(): Promise<void> {
        await Promise.all([this.workspace.ready, this.preferences.ready, this.workspaceMode.ready]);
        const root = this.workspace.tryGetRoots()[0]?.resource;
        if (root === undefined || !this.preferences.get<boolean>(AUTHORING_ENABLE_PREFERENCE_ID, false)) {
            return;
        }
        // a student's project, or one with a config already
        if ((await this.fileService.exists(root.resolve(SRC_CONFIG_FILE))) || (await this.fileService.exists(root.resolve(CONFIG_FILE)))) {
            return;
        }
        const declined = (await this.storage.getData<string[]>(NO_OFFER_KEY)) ?? [];
        if (declined.includes(root.toString())) {
            return;
        }

        const create = nls.localize('yukibana/authoring/configEditor/create', 'Create');
        const never = nls.localizeByDefault("Don't Show Again");
        const answer = await this.messages.info(
            nls.localize(
                'yukibana/authoring/configEditor/createOffer',
                'This folder has no {0}. Create one to configure it as an assignment?',
                SRC_CONFIG_FILE,
            ),
            create,
            never,
        );
        if (answer === create) {
            await this.openOrCreate();
        } else if (answer === never) {
            await this.storage.setData(NO_OFFER_KEY, [...declined, root.toString()]);
        }
    }
}
