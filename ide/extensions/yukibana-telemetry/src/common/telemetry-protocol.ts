/**
 * SPDX-License-Identifier: MIT
 */
import { RpcServer } from '@theia/core';
import type { ProctoringStatus } from '@yukibana/ide-cloud-ext/lib/common/exam-model';
import { ClientToServerPayload, ServerToClientPayload } from '@yukibana/telemetry-protocol';

/**
 * What the frontend tells the backend when live telemetry starts. The student, the collector and the token come from
 * the exam settings of `projectId`, which the backend reads itself (the student is the token's `sub`).
 */
export interface LiveSessionContext {
    /** The registry project of the window, whose exam settings have a non-null `telemetry` block. */
    projectId: string;
    clientVersion: string;
    configHash: string;
}

export const LiveTelemetryServicePath = 'yukibana/live-telemetry';
export const LiveTelemetryService = Symbol('LiveTelemetryService');
export interface LiveTelemetryService extends RpcServer<LiveTelemetryClient> {
    /** Starts live telemetry for the exam of `ctx.projectId`, once the student consented. Returns at once: nothing waits for the collector. */
    start(ctx: LiveSessionContext): Promise<void>;
    report(payload: ClientToServerPayload): void;
    stop(): void;
}

export interface LiveTelemetryClient {
    onCommand(command: ServerToClientPayload): void;
    onStateChanged(enabled: boolean): void;
    /** The connection to the collector, as the exam banner shows it; `undefined` once live telemetry stopped. */
    onConnectionChanged(status: ProctoringStatus | undefined): void;
}

export enum LiveEventPriority {
    NORMAL = 'normal',
    IMPORTANT = 'important',
}

export const LiveTelemetrySourceContribution = Symbol('LiveTelemetrySourceContribution');
export interface LiveTelemetrySourceContribution {
    start(): void;
    dispose(): void;
}
