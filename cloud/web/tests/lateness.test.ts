import { test, expect } from 'vitest';
import { AUTO_SUBMISSION_GRACE_SECONDS, isLate } from '../src/lib/lateness';

const deadline = new Date('2026-12-23T10:00:00Z');
const after = (seconds: number) => new Date(deadline.getTime() + seconds * 1000);

test('a submission sent by hand is late from the first moment after the deadline', () => {
    expect(isLate(deadline, deadline, 'manual')).toBe(false);
    expect(isLate(after(0.001), deadline, 'manual')).toBe(true);
});

test("the IDE's automatic submission, which arrives a moment after the deadline, is on time within the grace and late after it", () => {
    expect(isLate(after(0.9), deadline, 'auto')).toBe(false);
    expect(isLate(after(AUTO_SUBMISSION_GRACE_SECONDS), deadline, 'auto')).toBe(false);
    expect(isLate(after(AUTO_SUBMISSION_GRACE_SECONDS + 0.001), deadline, 'auto')).toBe(true);
});

test('nothing is late without a deadline', () => {
    expect(isLate(after(3600), null, 'manual')).toBe(false);
});
