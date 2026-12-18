/**
 * SPDX-License-Identifier: MIT
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { SCHEMA_VERSION } from '../src/common.js';
import { EXAM_SETTINGS_VERSION } from '../src/exam.js';
import { parseExamSettings, parseStudentSettings } from '../src/parsing.js';

/** A student's settings as the registry sends them for an exam with telemetry. */
const VALID = {
    version: EXAM_SETTINGS_VERSION,
    projectId: '01a0b563-aeff-7c42-ae73-5aab2f2b5a01',
    title: 'Algorithms, final exam',
    revision: 3,
    serverTime: '2026-12-17T13:58:12.345Z',
    refreshAfterSec: 60,
    timings: { start: '2026-12-17T14:00:00Z', deadline: '2026-12-17T16:00:00Z', closesAt: '2026-12-17T16:05:00Z' },
    submission: { autoSubmit: true, warnBeforeSec: [900, 300, 60] },
    telemetry: { websocketURL: 'wss://collector.example.org/ws/student/7d1e', token: 'eyJhbGciOiJFZERTQSJ9.e30.sig', expiresAt: '2026-12-17T16:15:00Z' },
};

/** What a test may do to a copy of `VALID`: anything a registry, or a student editing the stored file, could send. */
type Draft = Omit<typeof VALID, 'telemetry'> & { telemetry: (typeof VALID)['telemetry'] | null; [field: string]: unknown };

/** `VALID` with `change` applied to a deep copy of it, as text. */
function variant(change: (s: Draft) => void): string {
    const s: Draft = structuredClone(VALID);
    change(s);
    return JSON.stringify(s);
}

/** A copy of `VALID`'s telemetry block with its endpoint set to `url`. */
function endpoint(url: string): Draft['telemetry'] {
    return { ...VALID.telemetry, websocketURL: url };
}

const ACCEPTED: { name: string; text: string }[] = [
    { name: 'settings for an exam with telemetry', text: JSON.stringify(VALID) },
    {
        name: 'settings for an exam without telemetry (null)',
        text: variant(s => {
            s.telemetry = null;
        }),
    },
    {
        name: 'a plain ws: endpoint, as in development',
        text: variant(s => {
            s.telemetry = endpoint('ws://localhost:5432/ws/student/7d1e');
        }),
    },
    {
        name: 'settings with no warning before the deadline',
        text: variant(s => {
            s.submission.warnBeforeSec = [];
        }),
    },
    {
        name: 'a field this version does not know, which a newer registry may send',
        text: variant(s => {
            s['room'] = 'B-204';
        }),
    },
];

test.each(ACCEPTED)('the IDE accepts $name', ({ text }) => {
    const p = parseExamSettings(text);
    assert.ok(p.ok, p.ok ? '' : p.error);
});

const REFUSED: { name: string; text: string; error: RegExp }[] = [
    {
        name: 'a telemetry endpoint over http instead of ws or wss',
        text: variant(s => {
            s.telemetry = endpoint('https://collector.example.org/ws/student/7d1e');
        }),
        error: /"telemetry.websocketURL"/,
    },
    {
        name: 'a time with an offset instead of Z',
        text: variant(s => {
            s.timings.deadline = '2026-12-17T17:00:00+01:00';
        }),
        error: /"timings.deadline"/,
    },
    {
        name: 'settings without a close time, since an exam always closes',
        text: variant(s => {
            Reflect.deleteProperty(s.timings, 'closesAt');
        }),
        error: /"timings.closesAt"/,
    },
    {
        name: 'settings without the telemetry field, which must say null to mean none',
        text: variant(s => {
            Reflect.deleteProperty(s, 'telemetry');
        }),
        error: /"telemetry"/,
    },
    {
        name: 'settings of a version this IDE does not know',
        text: variant(s => {
            s.version = EXAM_SETTINGS_VERSION + 1;
        }),
        error: /"version"/,
    },
    {
        name: 'a project id that is not one the registry makes',
        text: variant(s => {
            s.projectId = '01a0b563-aeff-4c42-ae73-5aab2f2b5a01';
        }),
        error: /"projectId"/,
    },
    {
        name: 'a warning at zero seconds before the deadline',
        text: variant(s => {
            s.submission.warnBeforeSec = [300, 0];
        }),
        error: /"submission.warnBeforeSec\[1\]"/,
    },
    { name: 'text that is not JSON', text: '{"version":', error: /invalid JSON/ },
];

test.each(REFUSED)('the IDE refuses $name, naming the field', ({ text, error }) => {
    const p = parseExamSettings(text);
    assert.ok(!p.ok, 'expected a rejection');
    assert.match(p.error, error);
});

test('settings keep the times as the registry wrote them and lowercase the project id', () => {
    const p = parseExamSettings(
        variant(s => {
            s.projectId = '01A0B563-AEFF-7C42-AE73-5AAB2F2B5A01';
        }),
    );
    assert.ok(p.ok, p.ok ? '' : p.error);
    assert.equal(p.settings.projectId, '01a0b563-aeff-7c42-ae73-5aab2f2b5a01');
    assert.deepEqual(p.settings.timings, VALID.timings);
});

test('an exam is identified by its project: settings that still carry an examId parse, and the field is dropped', () => {
    const p = parseExamSettings(
        variant(s => {
            s['examId'] = '3f0c2a5e-8f1d-4b7a-9c3e-2d6b1a0f4e57';
        }),
    );
    assert.ok(p.ok, p.ok ? '' : p.error);
    assert.equal('examId' in p.settings, false);
    assert.equal(p.settings.projectId, VALID.projectId);
});

test('a yukibana.json that still has telemetry.liveTypingStats parses, and the flag switches nothing on', () => {
    const p = parseStudentSettings(JSON.stringify({ version: SCHEMA_VERSION, kind: 'rust-cargo', telemetry: { liveTypingStats: true } }));
    assert.ok(p.ok, p.ok ? '' : p.error);
    assert.equal('telemetry' in p.settings, false, 'the field is dropped, not kept for anything to read');
});
