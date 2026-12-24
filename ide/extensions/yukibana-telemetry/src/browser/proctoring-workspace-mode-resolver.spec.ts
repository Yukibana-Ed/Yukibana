// @vitest-environment jsdom
/**
 * SPDX-License-Identifier: MIT
 */
import { Emitter } from '@theia/core';
import { expect } from 'chai';
import { describe, it } from 'vitest';
import { ProctoringWorkspaceModeResolver } from './proctoring-workspace-mode-resolver';

/** Returns the resolver over a journal whose running state `set` changes. */
function resolverOver(running: boolean) {
    const emitter = new Emitter<boolean>();
    const journal = { isRunning: running, onDidChangeRunning: emitter.event };
    const resolver = new ProctoringWorkspaceModeResolver();
    Object.assign(resolver, { journal });
    const set = (r: boolean) => {
        journal.isRunning = r;
        emitter.fire(r);
    };
    return { resolver, set };
}

const CTX = { configState: { status: 'none' } } as never;

describe('ProctoringWorkspaceModeResolver', () => {
    it('makes the workspace proctored while live telemetry runs, above authoring', async () => {
        const { resolver } = resolverOver(true);
        expect(await resolver.resolve(CTX)).to.equal('proctored');
        expect(resolver.priority).to.be.greaterThan(100);
    });

    it('says nothing while live telemetry does not run, so the other resolvers decide', async () => {
        const { resolver } = resolverOver(false);
        expect(await resolver.resolve(CTX)).to.equal(undefined);
    });

    it('asks for the mode again when live telemetry starts or stops', async () => {
        const { resolver, set } = resolverOver(false);
        let changes = 0;
        resolver.onDidChange(() => changes++);
        set(true);
        expect(await resolver.resolve(CTX)).to.equal('proctored');
        set(false);
        expect(changes).to.equal(2);
    });
});
