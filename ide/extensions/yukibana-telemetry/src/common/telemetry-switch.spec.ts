/**
 * SPDX-License-Identifier: MIT
 */
/* eslint-disable no-null/no-null */ // the exam settings say no telemetry with null, as the registry sends it
import type { ExamSettings } from '@yukibana/config';
import type { StoredExam } from '@yukibana/ide-cloud-ext/lib/common/exam-model';
import { expect } from 'chai';
import { describe, it } from 'vitest';
import { telemetryProjectOf } from './telemetry-switch';

const NOW = Date.parse('2026-12-24T10:00:00Z');
const PROJECT = '0193A1B2-C3D4-7E5F-8A9B-0C1D2E3F4A5B';
const TELEMETRY = { websocketURL: 'ws://localhost:5432/ws/student/s', token: 'a.b.c', expiresAt: '2026-12-24T13:00:00Z' };

/** Returns the exam of `PROJECT` with `telemetry`, running now, or closed an hour ago when `closed`. */
function exam(telemetry: ExamSettings['telemetry'], closed = false): StoredExam {
    const timings = closed
        ? { start: '2026-12-24T07:00:00Z', deadline: '2026-12-24T08:55:00Z', closesAt: '2026-12-24T09:00:00Z' }
        : { start: '2026-12-24T09:00:00Z', deadline: '2026-12-24T12:00:00Z', closesAt: '2026-12-24T12:05:00Z' };
    return {
        settings: {
            version: 1,
            projectId: PROJECT,
            title: 'Exam',
            revision: 1,
            serverTime: new Date(NOW).toISOString(),
            refreshAfterSec: 60,
            timings,
            telemetry,
        },
        receivedAt: NOW,
        offset: 0,
    };
}

describe('telemetryProjectOf', () => {
    it('names the project, in lower case, when the settings have a telemetry block', () => {
        expect(telemetryProjectOf(exam(TELEMETRY), NOW)).to.equal(PROJECT.toLowerCase());
    });

    it('names none without exam settings, or with telemetry null', () => {
        expect(telemetryProjectOf(undefined, NOW)).to.equal(undefined);
        expect(telemetryProjectOf(exam(null), NOW)).to.equal(undefined);
        expect(telemetryProjectOf(exam(null), NOW, PROJECT.toLowerCase())).to.equal(undefined);
    });

    it('does not start once the exam has closed for the student', () => {
        expect(telemetryProjectOf(exam(TELEMETRY, true), NOW)).to.equal(undefined);
    });

    it('does not stop at the close either: the collector ends the session itself', () => {
        expect(telemetryProjectOf(exam(TELEMETRY, true), NOW, PROJECT.toLowerCase())).to.equal(PROJECT.toLowerCase());
    });
});
