/**
 * SPDX-License-Identifier: MIT
 */
/* eslint-disable no-null/no-null */ // the exam settings say no telemetry with null, as the registry sends it
import type { ExamSettings } from '@yukibana/config';
import { expect } from 'chai';
import { describe, it } from 'vitest';
import {
    clockOffset,
    countdown,
    DEFAULT_WARNINGS,
    dueWarning,
    formatRemaining,
    givenUpTo,
    MINUTE,
    nextStored,
    RECHECK_WITHOUT_EXAM,
    refreshDelay,
    retryDelay,
    RETRY_AFTER_FAILURE,
    serverNow,
    StoredExam,
    timesOf,
    warningSchedule,
} from './exam-model';

/** Present moment of the tests by the registry's clock, in ms since the epoch. */
const NOW = Date.parse('2026-12-23T13:00:00Z');
/** A project id, a uuidv7 as the schema requires. */
const PROJECT = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

/** Returns settings with revision `revision`, an exam from `NOW` to `NOW` + 2 h, closing 5 min later, changed by `fields`. */
function settings(revision = 1, fields: Partial<ExamSettings> = {}): ExamSettings {
    return {
        version: 1,
        projectId: PROJECT,
        title: 'Final exam',
        revision,
        serverTime: new Date(NOW).toISOString(),
        refreshAfterSec: 60,
        timings: {
            start: new Date(NOW).toISOString(),
            deadline: new Date(NOW + 120 * MINUTE).toISOString(),
            closesAt: new Date(NOW + 125 * MINUTE).toISOString(),
        },
        telemetry: null,
        ...fields,
    };
}

/** Returns `settings` kept as received at `NOW` with no clock offset. */
function stored(s: ExamSettings, offset = 0): StoredExam {
    return { settings: s, receivedAt: NOW, offset };
}

describe('clock', () => {
    it('measures the registry clock ahead of the laptop as a positive offset', () => {
        expect(clockOffset('2026-12-23T13:00:30Z', NOW)).to.equal(30_000);
        expect(clockOffset('2026-12-23T12:59:00Z', NOW)).to.equal(-60_000);
    });

    it('reads an unreadable serverTime as no correction', () => {
        expect(clockOffset('not a date', NOW)).to.equal(0);
    });

    it("gives the registry's time from the laptop's and the offset", () => {
        expect(serverNow(30_000, NOW)).to.equal(NOW + 30_000);
    });
});

describe('countdown', () => {
    const times = timesOf(settings());

    it('counts down to the deadline by the registry clock, not the laptop clock', () => {
        // The laptop is 2 minutes slow: the registry is 2 minutes further on, so 2 minutes fewer are left
        const offset = 2 * MINUTE;
        expect(countdown(times, offset, NOW + 60 * MINUTE)).to.deep.equal({ phase: 'running', remaining: 58 * MINUTE });
        expect(countdown(times, 0, NOW + 60 * MINUTE)).to.deep.equal({ phase: 'running', remaining: 60 * MINUTE });
    });

    it('reaches the deadline when the registry does, even while the laptop clock reads earlier', () => {
        const offset = 2 * MINUTE;
        expect(countdown(times, offset, NOW + 118 * MINUTE).phase).to.equal('over');
        expect(countdown(times, -2 * MINUTE, NOW + 121 * MINUTE).phase).to.equal('running');
    });

    it('counts down to the start before it, and to the close after the deadline', () => {
        expect(countdown(times, 0, NOW - 10 * MINUTE)).to.deep.equal({ phase: 'upcoming', remaining: 10 * MINUTE });
        expect(countdown(times, 0, NOW + 122 * MINUTE)).to.deep.equal({ phase: 'over', remaining: 3 * MINUTE });
        expect(countdown(times, 0, NOW + 125 * MINUTE)).to.deep.equal({ phase: 'closed', remaining: 0 });
    });

    it('puts each bound in the phase it starts', () => {
        expect(countdown(times, 0, NOW).phase).to.equal('running');
        expect(countdown(times, 0, NOW + 120 * MINUTE).phase).to.equal('over');
    });

    it('follows an extension: the same moment is running again', () => {
        const extended = timesOf(settings(2, { timings: { ...settings().timings, deadline: new Date(NOW + 150 * MINUTE).toISOString() } }));
        expect(countdown(times, 0, NOW + 130 * MINUTE).phase).to.equal('closed');
        expect(countdown(extended, 0, NOW + 130 * MINUTE)).to.deep.equal({ phase: 'running', remaining: 20 * MINUTE });
    });

    it('writes the time left as h:mm:ss, or m:ss under an hour, rounded up', () => {
        expect(formatRemaining(2 * 3600_000 + 5 * MINUTE + 3000)).to.equal('2:05:03');
        expect(formatRemaining(59 * MINUTE + 59_000)).to.equal('59:59');
        expect(formatRemaining(1)).to.equal('0:01');
        expect(formatRemaining(0)).to.equal('0:00');
        expect(formatRemaining(-5000)).to.equal('0:00');
    });
});

describe('warnings', () => {
    it('reads the setting as minutes before the deadline, largest first, once each', () => {
        expect(warningSchedule([1, 15, 5])).to.deep.equal([15, 5, 1]);
        expect(warningSchedule([5, 5, 10])).to.deep.equal([10, 5]);
        expect(warningSchedule([0.5])).to.deep.equal([0.5]);
    });

    it('drops what is not a positive number, and an empty list means none', () => {
        expect(warningSchedule([0, -5, '0', 'soon', '-3', null, Number.NaN, Infinity, 2])).to.deep.equal([2]);
        expect(warningSchedule([])).to.deep.equal([]);
    });

    it('reads minutes written as strings, as the Settings editor keeps them, like numbers', () => {
        expect(warningSchedule(['15', '5', '1'])).to.deep.equal([15, 5, 1]);
        expect(warningSchedule([' 10 ', 5, '2.5', '5'])).to.deep.equal([10, 5, 2.5]);
    });

    it('reads a setting that is not a list as the default', () => {
        expect(warningSchedule(undefined)).to.deep.equal([...DEFAULT_WARNINGS]);
        expect(warningSchedule('15')).to.deep.equal([15, 5, 1]);
    });

    it('gives each warning once the time left reaches it', () => {
        const schedule = warningSchedule([15, 5, 1]);
        expect(dueWarning(schedule, 16 * MINUTE, new Set())).to.equal(undefined);
        expect(dueWarning(schedule, 15 * MINUTE, new Set())).to.equal(15);
        expect(dueWarning(schedule, 10 * MINUTE, new Set([15]))).to.equal(undefined);
        expect(dueWarning(schedule, 5 * MINUTE, new Set([15]))).to.equal(5);
        expect(dueWarning(schedule, 30_000, new Set([15, 5]))).to.equal(1);
        expect(dueWarning(schedule, 30_000, new Set([15, 5, 1]))).to.equal(undefined);
    });

    it('gives only the nearest when several are due at once, and counts the larger ones given', () => {
        const schedule = warningSchedule([15, 5, 1]);
        expect(dueWarning(schedule, 3 * MINUTE, new Set())).to.equal(5);
        expect(givenUpTo(schedule, 5)).to.deep.equal([15, 5]);
    });

    it('gives none past the deadline, nor with no warnings set', () => {
        expect(dueWarning([15, 5, 1], 0, new Set())).to.equal(undefined);
        expect(dueWarning([], 30_000, new Set())).to.equal(undefined);
    });
});

describe('store rules', () => {
    it('takes new settings, and the same revision for its fresher serverTime', () => {
        const old = stored(settings(1));
        const same = stored(settings(1, { serverTime: '2026-12-23T13:05:00Z' }));
        const newer = stored(settings(2));
        expect(nextStored(old, { kind: 'found', exam: newer })).to.equal(newer);
        expect(nextStored(old, { kind: 'found', exam: same })).to.equal(same);
        expect(nextStored(undefined, { kind: 'found', exam: old })).to.equal(old);
    });

    it('keeps a higher revision over an answer that overtook it', () => {
        const newer = stored(settings(3));
        expect(nextStored(newer, { kind: 'found', exam: stored(settings(2)) })).to.equal(newer);
    });

    it('keeps the last good copy when there is no answer', () => {
        const kept = stored(settings(2));
        expect(nextStored(kept, { kind: 'unknown', reason: 'offline' })).to.equal(kept);
        expect(nextStored(undefined, { kind: 'unknown', reason: 'offline' })).to.equal(undefined);
    });

    it('forgets the copy when the registry says there are no settings (removed, or the exam deleted)', () => {
        expect(nextStored(stored(settings(2)), { kind: 'none' })).to.equal(undefined);
    });

    it('refetches every refreshAfterSec, sooner after a failure', () => {
        expect(refreshDelay(stored(settings(1, { refreshAfterSec: 30 })), false)).to.equal(30_000);
        expect(refreshDelay(stored(settings(1, { refreshAfterSec: 300 })), false)).to.equal(300_000);
        expect(refreshDelay(stored(settings(1, { refreshAfterSec: 300 })), true)).to.equal(RETRY_AFTER_FAILURE);
        expect(refreshDelay(stored(settings(1, { refreshAfterSec: 30 })), true)).to.equal(30_000);
    });

    it('asks about a project without an exam rarely, sooner after a failure', () => {
        expect(refreshDelay(undefined, false)).to.equal(RECHECK_WITHOUT_EXAM);
        expect(refreshDelay(undefined, true)).to.equal(RETRY_AFTER_FAILURE);
    });

    it('retries an automatic submission after 5 s, doubling up to a minute', () => {
        expect([1, 2, 3, 4, 5, 10].map(retryDelay)).to.deep.equal([5000, 10_000, 20_000, 40_000, 60_000, 60_000]);
    });
});
