/**
 * SPDX-License-Identifier: MIT
 */
import { URI } from '@theia/core';
import { expect } from 'chai';
import { describe, it } from 'vitest';
import { ReadOnlyPolicy } from './read-only-policy';

const ROOT = new URI('file:///home/student/exam');

describe('ReadOnlyPolicy', () => {
    it('makes only the globs read-only until a folder is locked', () => {
        const policy = new ReadOnlyPolicy();
        policy.update(ROOT, ['tests/**']);
        expect(policy.isFileReadonly(ROOT.resolve('src/main.c'))).to.equal(false);
        expect(policy.isFileReadonly(ROOT.resolve('tests/a.c'))).to.equal(true);
    });

    it('makes every file under a locked folder read-only, and nothing outside it', () => {
        const policy = new ReadOnlyPolicy();
        policy.update(ROOT, []);
        policy.lock(ROOT, 'The deadline has passed');
        expect(policy.isFileReadonly(ROOT.resolve('src/main.c'))).to.equal(true);
        expect(policy.isFileReadonly(ROOT)).to.equal(false);
        expect(policy.isFileReadonly(new URI('file:///home/student/other/main.c'))).to.equal(false);
        expect(policy.lockMessage).to.equal('The deadline has passed');
    });

    it('keeps the lock across a new config, and ends it on unlock, telling each change once', () => {
        const policy = new ReadOnlyPolicy();
        const seen: (string | undefined)[] = [];
        policy.onDidChangeLock(m => seen.push(m));
        policy.lock(ROOT, 'locked');
        policy.lock(ROOT, 'locked');
        policy.update(ROOT, []);
        expect(policy.isFileReadonly(ROOT.resolve('a.c'))).to.equal(true);
        policy.unlock();
        policy.unlock();
        expect(policy.isFileReadonly(ROOT.resolve('a.c'))).to.equal(false);
        expect(seen).to.deep.equal(['locked', undefined]);
    });
});
