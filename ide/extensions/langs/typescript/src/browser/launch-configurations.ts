/**
 * SPDX-License-Identifier: MIT
 */
import type { DebugConfiguration } from '@theia/debug/lib/common/debug-common';
import type { NodeToolchain } from '../common/node-toolchain-protocol';

/** Where a `typescript-node` project's program is when its `package.json` names no `main`. */
export const DEFAULT_MAIN = 'src/main.ts';

/**
 * Returns the program a `typescript-node` project runs: its `package.json`'s `main`, relative to the project root and
 * without a leading `./`, or {@link DEFAULT_MAIN} when the manifest is missing (`undefined`), does not parse, or names
 * none.
 */
export function mainOf(manifest: string | undefined): string {
    if (manifest === undefined) {
        return DEFAULT_MAIN;
    }
    try {
        const main: unknown = (JSON.parse(manifest) as Record<string, unknown>)['main'];
        return typeof main === 'string' && main.trim() !== '' ? main.trim().replace(/^\.\//, '') : DEFAULT_MAIN;
    } catch {
        return DEFAULT_MAIN;
    }
}

/**
 * What every launch shares: js-debug's `node` type, so a breakpoint in a `.ts` file stops there (Node.js replaces the
 * types with spaces, so lines and columns do not move and no source map is needed); the installed `node`; the project
 * root as the working directory; and the integrated terminal, the one place a program can read what the student types.
 */
function base(name: string, toolchain: NodeToolchain): DebugConfiguration {
    return {
        type: 'node',
        request: 'launch',
        name,
        cwd: '${workspaceFolder}',
        runtimeExecutable: toolchain.node,
        env: { PATH: toolchain.path },
        console: 'integratedTerminal',
        skipFiles: ['<node_internals>/**'],
    };
}

/** Returns the launch of `program` (relative to the project root, as {@link mainOf} gives it), as `node <program>` runs it. */
export function runConfiguration(program: string, toolchain: NodeToolchain): DebugConfiguration {
    return { ...base('Run', toolchain), program: `\${workspaceFolder}/${program}` };
}

/**
 * Returns the launch of the project's tests: `node --test`, which runs every file its patterns find (`*.test.ts`,
 * `*-test.ts`, files under `test/`, …) outside `node_modules`, each in its own process, and exits 1 when one fails.
 */
export function testConfiguration(toolchain: NodeToolchain): DebugConfiguration {
    return { ...base('Test', toolchain), runtimeArgs: ['--test'] };
}
