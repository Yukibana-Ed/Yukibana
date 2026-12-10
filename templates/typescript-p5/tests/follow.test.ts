import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approach } from '../src/follow.ts';

test('a fraction of 0 stays and 1 arrives', () => {
    assert.deepEqual(approach({ x: 0, y: 0 }, { x: 10, y: 20 }, 0), { x: 0, y: 0 });
    assert.deepEqual(approach({ x: 0, y: 0 }, { x: 10, y: 20 }, 1), { x: 10, y: 20 });
});

test('half way is the middle', () => {
    assert.deepEqual(approach({ x: 0, y: 0 }, { x: 10, y: 20 }, 0.5), { x: 5, y: 10 });
});
