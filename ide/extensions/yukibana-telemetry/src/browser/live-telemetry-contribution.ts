/**
 * SPDX-License-Identifier: MIT
 */
import { ContributionProvider } from '@theia/core';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { LiveTelemetrySourceContribution } from '../common/telemetry-protocol';
import { LiveTelemetryJournal } from './live-telemetry-journal';

/** Starts the sources of live telemetry once it runs (exam settings with telemetry, and the student's consent), never before. */
@injectable()
export class LiveTelemetryContribution implements FrontendApplicationContribution {
    @inject(ContributionProvider) @named(LiveTelemetrySourceContribution) protected readonly sources!: ContributionProvider<LiveTelemetrySourceContribution>;
    @inject(LiveTelemetryJournal) protected readonly journal!: LiveTelemetryJournal;

    protected started = false;

    onStart(): void {
        this.journal.onDidStart(() => this.startSources());
        if (this.journal.isRunning) {
            this.startSources();
        }
    }

    protected startSources(): void {
        if (this.started) {
            return;
        }
        this.started = true;
        for (const source of this.sources.getContributions()) {
            source.start();
        }
    }
}
