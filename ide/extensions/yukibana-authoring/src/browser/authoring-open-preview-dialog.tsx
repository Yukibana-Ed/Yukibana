/**
 * SPDX-License-Identifier: MIT
 */
import { nls } from '@theia/core';
import { Dialog } from '@theia/core/lib/browser';
import { ReactDialog } from '@theia/core/lib/browser/dialogs/react-dialog';
import { Plan } from '@yukibana/client/starter';
import * as React from 'react';

export type OpenPreviewResult = 'cancel' | 'current-window' | 'new-window';
export const AUTHORING_OPEN_PREVIEW_CONTENT_CLASS = 'yukibana-authoringOpenPreview';

export class AuthoringOpenPreviewDialog extends ReactDialog<OpenPreviewResult> {
    protected result: OpenPreviewResult = 'cancel';
    protected readonly currentButton: HTMLButtonElement;
    protected readonly newButton: HTMLButtonElement;

    constructor(protected readonly plan: Plan) {
        super({ title: nls.localize('yukibana/authoring/openPreview/title', 'Open preview') });
        this.appendCloseButton(Dialog.CANCEL);
        this.currentButton = this.appendButton(nls.localize('yukibana/authoring/openPreview/thisWindow', 'In this window'), false);
        this.newButton = this.appendButton(nls.localize('yukibana/authoring/openPreview/newWindow', 'In a new window'), true);
        if (plan.problems.length !== 0) {
            this.currentButton.disabled = true;
            this.newButton.disabled = true;
        }
        this.addAction(
            this.currentButton,
            () => {
                this.result = 'current-window';
                void this.accept();
            },
            'click',
        );
        this.addAction(
            this.newButton,
            () => {
                this.result = 'new-window';
                void this.accept();
            },
            'click',
        );
    }

    get value(): OpenPreviewResult {
        return this.result;
    }

    protected renderProblems(): React.ReactNode | undefined {
        if (this.plan.problems.length === 0) {
            return undefined;
        }
        const title = nls.localize('yukibana/authoring/openPreview/problemsTitle', 'Problems');
        return (
            <div className='openPreview-problems'>
                <h3>{title}</h3>
                <ul>
                    {this.plan.problems.map(p => (
                        <li key={p}>{p}</li>
                    ))}
                </ul>
            </div>
        );
    }

    protected renderWarnings(): React.ReactNode | undefined {
        if (this.plan.warnings.length === 0) {
            return undefined;
        }
        const title = nls.localize('yukibana/authoring/openPreview/warningsTitle', 'Warnings');
        return (
            <div className='openPreview-warnings'>
                <h3>{title}</h3>
                <ul>
                    {this.plan.warnings.map(p => (
                        <li key={p}>{p}</li>
                    ))}
                </ul>
            </div>
        );
    }

    protected render(): React.ReactNode {
        const problems = this.renderProblems();
        const warnings = this.renderWarnings();
        const onlyWarningsLabel = nls.localize('yukibana/authoring/openPreview/onlyWarnings', 'Please note the warnings above. You may still open the preview workspace.');
        const fixProblemsLabel = nls.localize('yukibana/authoring/openPreview/fixProblems', 'Please fix the problems above and try again.');
        const defaultDetailsLabel = nls.localize('yukibana/authoring/openPreview/defaultDetails', 'Where do you want to open the preview workspace?');

        const details = problems ? fixProblemsLabel : warnings ? onlyWarningsLabel : defaultDetailsLabel;

        return (
            <div className={AUTHORING_OPEN_PREVIEW_CONTENT_CLASS}>
                {problems}
                {warnings}
                <p>{details}</p>
            </div>
        );
    }
}
