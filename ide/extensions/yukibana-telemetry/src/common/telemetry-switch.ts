/**
 * SPDX-License-Identifier: MIT
 */
import { countdown, StoredExam, timesOf } from '@yukibana/ide-cloud-ext/lib/common/exam-model';

/**
 * Returns the project whose exam asks for live telemetry now, or `undefined` for none, given the exam settings of the
 * window's project (`exam`), this computer's clock `localNow`, and the project it was asked for until now (`current`).
 *
 * The `telemetry` block being non-null is the only switch (exam design, decision 3). An exam that has closed for this
 * student does not start it (reopening the project after the exam asks for nothing), but does not stop it either: the
 * collector ends the exam session itself (4410), which the banner shows.
 */
export function telemetryProjectOf(exam: StoredExam | undefined, localNow: number, current?: string): string | undefined {
    if (!exam?.settings.telemetry) {
        return undefined;
    }
    const project = exam.settings.projectId.toLowerCase();
    if (project !== current && countdown(timesOf(exam.settings), exam.offset, localNow).phase === 'closed') {
        return undefined;
    }
    return project;
}
