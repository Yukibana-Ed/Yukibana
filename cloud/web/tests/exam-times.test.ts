import { test, expect } from 'vitest';
import {
    countdown,
    examStatusOf,
    extraTimeOf,
    inWords,
    minutesOf,
    needsMarkingReady,
    shiftedBy,
    sittingStateOf,
    startingAt,
    statusLine,
    warningsOf,
    type ExamClock,
} from '../src/lib/exam-times';

const at = (iso: string) => new Date(iso);
const exam = (over: Partial<ExamClock> = {}): ExamClock & { deadline: Date } => ({
    readyAt: at('2026-12-18T08:00:00Z'),
    closedAt: null,
    start: at('2026-12-18T13:00:00Z'),
    deadline: at('2026-12-18T15:00:00Z'),
    lastClosesAt: at('2026-12-18T15:35:00Z'),
    ...over,
});

test.each([
    ['an exam nobody marked ready is a draft, even once it should have started', { readyAt: null }, '2026-12-18T14:00:00Z', 'draft'],
    ['a ready exam before its start is ready', {}, '2026-12-18T12:59:59Z', 'ready'],
    ['a ready exam runs from its start', {}, '2026-12-18T13:00:00Z', 'running'],
    ['it still runs while the participant with the most extra time may submit', {}, '2026-12-18T15:34:59Z', 'running'],
    ['it has ended once the last participant’s close has passed', {}, '2026-12-18T15:35:00Z', 'ended'],
    ['a closed exam is closed whatever the time', { closedAt: at('2026-12-18T13:30:00Z') }, '2026-12-18T13:31:00Z', 'closed'],
] as const)('%s', (_, over, now, status) => {
    expect(examStatusOf(exam(over), at(now))).toBe(status);
});

test.each([
    [{}, '2026-12-18T11:00:00Z', 'Upcoming · starts in 2 h'],
    [{ readyAt: null }, '2026-12-18T12:40:00Z', 'Not ready · starts in 20 min'],
    [{ readyAt: null }, '2026-12-18T13:01:00Z', 'Not ready · participants are waiting for the teacher'],
    [{}, '2026-12-18T14:15:00Z', 'Running · deadline in 45 min'],
    [{}, '2026-12-18T15:10:00Z', 'Running · past the deadline, until the last close'],
    [{ closedAt: at('2026-12-18T16:00:00Z') }, '2026-12-18T16:00:00Z', 'Closed'],
] as const)('the status line of %j at %s says “%s”', (over, now, line) => {
    expect(statusLine(exam(over), at(now))).toBe(line);
});

test('staff are warned within the hour before an exam they have not marked ready, and after its start', () => {
    const draft = exam({ readyAt: null });
    expect(needsMarkingReady(draft, at('2026-12-18T11:59:00Z'))).toBe(false);
    expect(needsMarkingReady(draft, at('2026-12-18T12:01:00Z'))).toBe(true);
    expect(needsMarkingReady(draft, at('2026-12-18T14:00:00Z'))).toBe(true);
    expect(needsMarkingReady(exam(), at('2026-12-18T12:30:00Z'))).toBe(false);
    expect(needsMarkingReady(exam({ readyAt: null, closedAt: at('2026-12-18T12:00:00Z') }), at('2026-12-18T12:30:00Z'))).toBe(false);
});

test('starting now and delaying keep the exam’s length and its grace after the deadline', () => {
    const times = { start: at('2026-12-18T13:00:00Z'), deadline: at('2026-12-18T15:00:00Z'), closesAt: at('2026-12-18T15:05:00Z') };
    expect(startingAt(times, at('2026-12-18T12:30:00Z'))).toEqual({
        start: at('2026-12-18T12:30:00Z'),
        deadline: at('2026-12-18T14:30:00Z'),
        closesAt: at('2026-12-18T14:35:00Z'),
    });
    expect(shiftedBy(times, 15 * 60_000)).toEqual({ start: at('2026-12-18T13:15:00Z'), deadline: at('2026-12-18T15:15:00Z'), closesAt: at('2026-12-18T15:20:00Z') });
});

test.each([
    ['15, 5, 1', [900, 300, 60]],
    ['1 5 15', [900, 300, 60]],
    ['5,5', [300]],
    ['', []],
    ['  ', []],
] as const)('the warnings “%s” are %j seconds before the deadline', (typed, seconds) => {
    expect(warningsOf(typed)).toEqual({ ok: true, value: seconds });
});

test.each(['0', '-5', '1.5', 'ten'])('the warning “%s” is refused, naming it', typed => {
    const r = warningsOf(typed);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.why).toContain(`"${typed.replace(/^-/, '-')}"`);
});

test('the warnings field writes back what it reads', () => {
    expect(minutesOf([900, 300, 60])).toBe('15, 5, 1');
    expect(minutesOf([90])).toBe('1.5');
    expect(minutesOf([])).toBe('');
});

test.each([
    ['', 0],
    ['0', 0],
    ['30', 1800],
] as const)('an extra time of “%s” minutes is %i seconds', (typed, seconds) => {
    expect(extraTimeOf(typed)).toEqual({ ok: true, value: seconds });
});

test.each(['-5', '2.5', 'half an hour'])('an extra time of “%s” is refused', typed => {
    expect(extraTimeOf(typed).ok).toBe(false);
});

test.each([
    [3 * 86_400_000, '3 days'],
    [2 * 3_600_000 + 5 * 60_000, '2 h 5 min'],
    [3_600_000, '1 h'],
    [12 * 60_000, '12 min'],
    [-12 * 60_000, '12 min'],
    [30_000, 'under a minute'],
] as const)('%i ms is “%s”', (ms, words) => {
    expect(inWords(ms)).toBe(words);
});

test.each([
    [86_400_000 + 3_723_000, '1 day 01:02:03'],
    [3_723_000, '1:02:03'],
    [245_000, '04:05'],
    [999, '00:00'],
    [-5000, '00:00'],
] as const)('a countdown of %i ms reads %s', (ms, shown) => {
    expect(countdown(ms)).toBe(shown);
});

test.each([
    [true, '2026-12-18T12:59:59Z', 'upcoming'],
    [false, '2026-12-18T12:59:59Z', 'upcoming'],
    [false, '2026-12-18T13:00:00Z', 'waiting'],
    [true, '2026-12-18T13:00:00Z', 'running'],
    [true, '2026-12-18T15:05:00Z', 'over'],
    [false, '2026-12-18T15:05:00Z', 'over'],
] as const)('a student whose exam is ready: %s, at %s, sees it as %s', (ready, now, state) => {
    expect(sittingStateOf({ ready, start: at('2026-12-18T13:00:00Z'), closesAt: at('2026-12-18T15:05:00Z') }, at(now))).toBe(state);
});
