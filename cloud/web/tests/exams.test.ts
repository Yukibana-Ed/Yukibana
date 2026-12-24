import { test, expect } from 'vitest';
import { examSettingsSchema } from '@yukibana/config/exam';
import { examSettingsOf, InvalidExamSettings, triggerOf, type ExamSettingsRow } from '../src/lib/exams';

test.each([
    ['auto', 'auto'],
    ['manual', 'manual'],
    [null, 'manual'],
    ['', 'manual'],
    ['AUTO', 'manual'],
    ['scheduled', 'manual'],
] as const)('a submission sent with ?trigger=%j is recorded as %s', (given, recorded) => {
    expect(triggerOf(given)).toBe(recorded);
});

const row: ExamSettingsRow = {
    project_id: '01a0b563-aeff-7c42-ae73-5aab2f2b5a01',
    title: 'Midterm',
    revision: '4',
    server_time: new Date('2026-12-18T12:59:58.123Z'),
    refresh_after_sec: 60,
    start: new Date('2026-12-18T13:00:00Z'),
    deadline: new Date('2026-12-18T16:00:00Z'),
    closes_at: new Date('2026-12-18T16:05:00Z'),
    telemetry: false,
    websocket_url: null,
    ready: true,
    session_ref: null,
};

test("a student's exam settings carry their own times in UTC, the registry's clock and their revision, as the contract says", () => {
    const settings = examSettingsOf(row);
    expect(settings).toEqual({
        version: 1,
        projectId: row.project_id,
        title: 'Midterm',
        revision: 4,
        serverTime: '2026-12-18T12:59:58.123Z',
        refreshAfterSec: 60,
        timings: { start: '2026-12-18T13:00:00.000Z', deadline: '2026-12-18T16:00:00.000Z', closesAt: '2026-12-18T16:05:00.000Z' },
        telemetry: null,
    });
    expect(examSettingsSchema.parse(settings)).toEqual(settings);
});

test('an exam with telemetry gives none unless the registry signed a token for it', () => {
    expect(examSettingsOf({ ...row, telemetry: true, websocket_url: 'wss://collector.example/ws/student/s1', session_ref: 's1' }).telemetry).toBeNull();
    const telemetry = { websocketURL: 'wss://collector.example/ws/student/s1', token: 'a.b.c', expiresAt: '2026-12-18T16:20:00.000Z' };
    const settings = examSettingsOf({ ...row, telemetry: true, websocket_url: telemetry.websocketURL, session_ref: 's1' }, telemetry);
    expect(settings.telemetry).toEqual(telemetry);
    expect(examSettingsSchema.parse(settings)).toEqual(settings);
});

test('settings the contract cannot carry are the registry’s bug, named, never sent', () => {
    expect(() => examSettingsOf({ ...row, revision: '9007199254740993' })).toThrow(InvalidExamSettings);
    expect(() => examSettingsOf({ ...row, revision: '9007199254740993' })).toThrow(/revision/);
    expect(() => examSettingsOf({ ...row, project_id: 'not-a-project' })).toThrow(/projectId/);
});
