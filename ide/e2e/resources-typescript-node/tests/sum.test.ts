import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sum } from '../src/sum.ts';

test('adds every value', () => {
    assert.equal(sum([1, 2, 3]), 6);
});
