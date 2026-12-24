/**
 * SPDX-License-Identifier: MIT
 */
import { Event, URI } from '@theia/core';
import { inject, injectable } from '@theia/core/shared/inversify';
import { WorkspaceConfigState } from '@yukibana/ide-ext/lib/browser/config/workspace-config-source';
import { WorkspaceMode, WorkspaceModeResolver } from '@yukibana/ide-ext/lib/common/yukibana-workspace-mode-resolver';
import { LiveTelemetryJournal } from './live-telemetry-journal';

/**
 * The workspace is `proctored` while live telemetry runs in this window: the exam settings of its project have a
 * `telemetry` block and the student consented. It stays so after the collector ends the exam session (the journal
 * runs until the settings drop telemetry or the window closes), so the mode does not flicker at the end.
 *
 * Above authoring (100): an exam is proctored whatever else the folder is.
 */
@injectable()
export class ProctoringWorkspaceModeResolver implements WorkspaceModeResolver {
    @inject(LiveTelemetryJournal) protected readonly journal!: LiveTelemetryJournal;

    readonly priority = 200;

    get onDidChange(): Event<void> {
        return Event.map(this.journal.onDidChangeRunning, () => undefined);
    }

    async resolve(_ctx: { workspaceRoot?: URI; configState: WorkspaceConfigState }): Promise<WorkspaceMode | undefined> {
        return this.journal.isRunning ? 'proctored' : undefined;
    }
}
