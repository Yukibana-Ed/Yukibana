import assert from 'node:assert/strict';
import { test } from 'node:test';
import { greeting } from '../../src/greeting.ts';

test('a blank name greets the world', () => {
    assert.equal(greeting('   '), 'Hello, world!');
});

test('surrounding spaces are not part of the name', () => {
    assert.equal(greeting('  Grace '), 'Hello, Grace!');
});
