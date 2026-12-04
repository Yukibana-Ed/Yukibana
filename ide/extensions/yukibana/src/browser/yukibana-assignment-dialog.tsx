/**
 * SPDX-License-Identifier: MIT
 */
import { Disposable, Emitter, ILogger, MaybePromise, nls } from '@theia/core';
import { Dialog, FrontendApplication, FrontendApplicationContribution, Message, StatusBar, StatusBarAlignment } from '@theia/core/lib/browser';
import { ClipboardService } from '@theia/core/lib/browser/clipboard-service';
import { ReactDialog } from '@theia/core/lib/browser/dialogs/react-dialog';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { StudentConfig } from '@yukibana/config';
import * as React from 'react';
import { ConfigProvider } from './config/config-provider';

export const ASSIGNMENT_DETAILS_CONTENT_CLASS = 'yukibana-assignmentDetailsDialog';

@injectable()
export class AssignmentDetailsService implements FrontendApplicationContribution, Disposable {
    @inject(ConfigProvider) protected readonly configProvider!: ConfigProvider;

    protected _config?: StudentConfig;
    protected _hash?: string;

    protected listener?: Disposable;

    protected readonly onUpdatedEmitter = new Emitter<void>();
    readonly onUpdated = this.onUpdatedEmitter.event;

    protected _loaded: boolean = false;

    configure(_app: FrontendApplication): void {
        this.listener = this.configProvider.onConfigChanged(config => this.updateConfig(config));
    }

    dispose(): void {
        this.listener?.dispose();
    }

    protected async updateConfig(config: StudentConfig): Promise<void> {
        this._config = config;
        this._hash = await this.configProvider.getHash();
        this._loaded = true;
        this.onUpdatedEmitter.fire();
    }

    get projectId(): string | null | undefined {
        return this._config?.projectId;
    }

    get releaseId(): string | null | undefined {
        // TODO
        return undefined;
    }

    get hash(): string | undefined {
        return this._hash;
    }

    get loaded(): boolean {
        return this._loaded;
    }
}

export class AssignmentDetailsDialog extends ReactDialog<void> {
    protected readonly listener: Disposable;
    protected readonly copyBtn: HTMLButtonElement;

    protected copyTimer?: ReturnType<typeof setTimeout>;
    protected copied: boolean = false;

    constructor(
        protected readonly details: AssignmentDetailsService,
        protected readonly clipboard: ClipboardService,
    ) {
        super({ title: nls.localize('yukibana/assignmentDetails/title', 'Assignment Details') });
        this.copyBtn = this.appendButton(nls.localizeByDefault('Copy'), false);
        this.copyBtn.disabled = true;
        this.appendAcceptButton(Dialog.OK);

        this.listener = this.details.onUpdated(() => this.update());
    }

    dispose(): void {
        this.listener.dispose();
    }

    protected override onAfterAttach(msg: Message): void {
        super.onAfterAttach(msg);
        this.addAction(this.copyBtn, () => this.copyDetails(), 'click');
    }

    protected renderDetails(): React.ReactNode {
        const projectIdLabel = nls.localize('yukibana/assigmentDetails/projectId', 'Project ID');
        const releaseIdLabel = nls.localize('yukibana/assigmentDetails/releaseId', 'Release ID');
        const configHashLabel = nls.localize('yukibana/assigmentDetails/configHash', 'Config hash');

        const projectId = this.details.projectId;
        const releaseId = this.details.releaseId;
        const configHash = this.details.hash;
        return (
            <ul>
                <li>
                    <strong>{projectIdLabel}</strong>: {projectId ?? '-'}
                </li>
                <li>
                    <strong>{releaseIdLabel}</strong>: {releaseId ?? '-'}
                </li>
                <li>
                    <strong>{configHashLabel}</strong>: {configHash ?? '-'}
                </li>
            </ul>
        );
    }

    protected renderLoading(): React.ReactNode {
        return (
            <>
                <div className='theia-spin'>
                    <span className='codicon codicon-loading'></span>
                    <p>{nls.localize('yukibana/assignmentDetails/loading', 'Loading...')}</p>
                </div>
            </>
        );
    }

    protected render(): React.ReactNode {
        this.copyBtn.disabled = !this.details.loaded && !this.copied;

        const description = nls.localize('yukibana/assigmentDetails/description', 'Here is some information about the assignment currently opened in this workspace');

        return (
            <div className={ASSIGNMENT_DETAILS_CONTENT_CLASS}>
                <p>{description}</p>
                {this.details.loaded ? this.renderDetails() : this.renderLoading()}
            </div>
        );
    }

    get value(): undefined {
        return undefined;
    }

    protected copyDetails(): void {
        if (this.details.loaded) {
            this.clipboard.writeText(
                JSON.stringify(
                    {
                        projectId: this.details.projectId,
                        releaseId: this.details.releaseId,
                        configHash: this.details.hash,
                    },
                    undefined,
                    2,
                ),
            );
            this.copyBtn.innerText = nls.localizeByDefault('Copied!');
            this.copyBtn.disabled = true;
            this.copied = true;
            clearTimeout(this.copyTimer);
            this.copyTimer = setTimeout(() => {
                this.copyBtn.innerText = nls.localizeByDefault('Copy');
                this.copyBtn.disabled = false;
                this.copied = false;
            }, 2000);
        }
    }
}

@injectable()
export class AssignmentDetailsContribution implements FrontendApplicationContribution, Disposable {
    @inject(AssignmentDetailsService) protected readonly details!: AssignmentDetailsService;
    @inject(StatusBar) protected readonly statusBar!: StatusBar;
    @inject(ClipboardService) protected readonly clipboard!: ClipboardService;

    @inject(ILogger) @named('yukibana:AssignmentDetailsContribution') protected readonly logger!: ILogger;

    protected listener?: Disposable;

    onStart(_app: FrontendApplication): MaybePromise<void> {
        void this.logger.info('initializing');
        this.setStatusBarElement();
        this.listener = this.details.onUpdated(() => this.setStatusBarElement());
    }

    dispose(): void {
        void this.logger.info('disposing');
        this.listener?.dispose();
    }

    protected setStatusBarElement(): void {
        void this.logger.info('updating');
        void this.statusBar.setElement('assignment-details', {
            text: '$(codicon-repo)',
            alignment: StatusBarAlignment.RIGHT,
            priority: 200,
            tooltip: this.details.loaded
                ? nls.localize('yukibana/assignmentDetails/indicatorTooltip', 'Click for more info')
                : nls.localize('yukibana/assignmentDetails/loading', 'Loading...'),
            onclick: () => new AssignmentDetailsDialog(this.details, this.clipboard).open(),
        });
    }
}
