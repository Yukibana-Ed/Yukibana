/**
 * SPDX-License-Identifier: MIT
 */
import { Emitter } from '@theia/core';
import { injectable } from '@theia/core/shared/inversify';
import type { ProctoringStatus } from '@yukibana/ide-cloud-ext/lib/common/exam-model';
import { ServerToClientPayload } from '@yukibana/telemetry-protocol';
import { LiveTelemetryClient } from '../common/telemetry-protocol';

@injectable()
export class LiveTelemetryClientImpl implements LiveTelemetryClient {
    protected readonly onCommandEmitter = new Emitter<ServerToClientPayload>();
    readonly onCommand$ = this.onCommandEmitter.event;

    protected readonly onStateChangedEmitter = new Emitter<boolean>();
    readonly onStateChanged$ = this.onStateChangedEmitter.event;

    protected readonly onConnectionChangedEmitter = new Emitter<ProctoringStatus | undefined>();
    readonly onConnectionChanged$ = this.onConnectionChangedEmitter.event;

    onConnectionChanged(status: ProctoringStatus | undefined): void {
        this.onConnectionChangedEmitter.fire(status);
    }

    onCommand(cmd: ServerToClientPayload): void {
        this.onCommandEmitter.fire(cmd);
    }

    onStateChanged(enabled: boolean): void {
        this.onStateChangedEmitter.fire(enabled);
    }
}
