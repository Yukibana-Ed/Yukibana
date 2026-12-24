/**
 * SPDX-License-Identifier: MIT
 */
import { Emitter } from '@theia/core';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { ExamSession } from '@yukibana/ide-cloud-ext/lib/browser/exam/exam-session';
import { telemetryProjectOf } from '../common/telemetry-switch';

/**
 * Whether live telemetry runs in this window, decided from the exam settings only ({@link ExamSession}, the cloud
 * extension's copy for the window's project): see {@link telemetryProjectOf}. Nothing else turns it on.
 */
@injectable()
export class LiveTelemetryPolicy {
    @inject(ExamSession) protected readonly exams!: ExamSession;

    protected current: string | undefined;
    protected readonly onDidChangeEmitter = new Emitter<string | undefined>();
    /** Fires with {@link project} when it changes. */
    readonly onDidChange = this.onDidChangeEmitter.event;

    /** The project whose exam asks for live telemetry now, or `undefined`. */
    get project(): string | undefined {
        return this.current;
    }

    @postConstruct()
    protected init(): void {
        this.exams.onDidChange(() => this.update());
        this.update();
    }

    protected update(): void {
        const next = telemetryProjectOf(this.exams.current, Date.now(), this.current);
        if (next !== this.current) {
            this.current = next;
            this.onDidChangeEmitter.fire(next);
        }
    }
}
