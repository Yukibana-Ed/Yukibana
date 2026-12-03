/**
 * SPDX-License-Identifier: MIT
 */
import { Widget } from '@theia/core/lib/browser';
import { injectable } from '@theia/core/shared/inversify';
import { DefaultTestExecutionProgressService } from '@theia/test/lib/browser/test-execution-progress-service';

/**
 * A test execution progress service which always shows test outputs if the `testing.openTesting` preference is set to `openOnTestStart`,
 * ignoring `preserveFocus`
 */
@injectable()
export class YukibanaTestExecutionProgressService extends DefaultTestExecutionProgressService {
    async onTestRunRequested(_preserveFocus: boolean): Promise<void> {
        const openTesting = this.testPreferences['testing.openTesting'];
        if (openTesting === 'openOnTestStart') {
            await this.openTestResultView();
            await this.testOutputView.openView({ activate: false });
        }
    }

    async openTestResultView(): Promise<Widget> {
        return this.testResultView.openView({ activate: true });
    }
}
