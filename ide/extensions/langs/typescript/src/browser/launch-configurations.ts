/**
 * SPDX-License-Identifier: MIT
 */
import type { DebugConfiguration } from '@theia/debug/lib/common/debug-common';
import type { ProcessTaskConfiguration } from '@theia/task/lib/common/process/task-protocol';
import { PanelKind, RevealKind } from '@theia/task/lib/common/task-protocol';
import type { NodeToolchain } from '../common/node-toolchain-protocol';

/** Where a `typescript-node` project's program is when its `package.json` names no `main` and has no `start` script. */
export const DEFAULT_MAIN = 'src/main.ts';

/**
 * The `test` script `npm init` writes, which only fails: a project that has it has no tests of its own to name, so Run
 * Tests runs `node --test` as it would without one.
 */
export const NPM_INIT_TEST = 'echo "Error: no test specified" && exit 1';

/** What Run and Run Tests take from a project's `package.json`; a field the manifest lacks or gets wrong is absent. */
export interface PackageManifest {
    /** `main`, relative to the project root and without a leading `./`. */
    readonly main?: string;
    /** `scripts`, by name: only the ones whose command is a string that is not blank. */
    readonly scripts: Readonly<Record<string, string>>;
}

/**
 * Returns what Run and Run Tests take from `text`, a `package.json`: nothing (no `main`, no scripts) when there is none
 * (`undefined`), or it does not parse, so a project without a manifest still runs its {@link DEFAULT_MAIN}.
 */
export function manifestOf(text: string | undefined): PackageManifest {
    let json: unknown;
    try {
        json = text === undefined ? undefined : JSON.parse(text);
    } catch {
        json = undefined;
    }
    const scripts: Record<string, string> = {};
    const declared: unknown = isRecord(json) ? json['scripts'] : undefined;
    if (isRecord(declared)) {
        for (const [name, command] of Object.entries(declared)) {
            if (typeof command === 'string' && command.trim() !== '') {
                scripts[name] = command;
            }
        }
    }
    const main: unknown = isRecord(json) ? json['main'] : undefined;
    return typeof main === 'string' && main.trim() !== '' ? { main: main.trim().replace(/^\.\//, ''), scripts } : { scripts };
}

/**
 * What a launch runs: an npm script of the project (`npm run <script>`), a program (`node <program>`, relative to the
 * project root), or the project's tests found by Node.js itself (`node --test`).
 */
export type Launch = { readonly script: string } | { readonly program: string } | { readonly nodeTest: true };

/**
 * Returns what Run starts in a `typescript-node` project: its `start` script, as `npm start` would, so a template says
 * how its program runs where npm already looks (`"start": "node src/server.ts --port 8080"`), and the student can run
 * it the same way outside the IDE; else the program its `main` names, else {@link DEFAULT_MAIN}.
 */
export function runLaunch(manifest: PackageManifest): Launch {
    if (manifest.scripts['start'] !== undefined) {
        return { script: 'start' };
    }
    return { program: manifest.main ?? DEFAULT_MAIN };
}

/**
 * Returns what Run Tests starts: the project's `test` script, as `npm test` would (`"test": "vitest run"`, or `"test":
 * "node --test tests/*.test.ts"`, as `node --test` takes files and globs, not folders), unless it is
 * {@link NPM_INIT_TEST}; else `node --test`, which runs every file its patterns find (`*.test.ts`, `*-test.ts`, files
 * under `test/`, …) outside `node_modules`.
 */
export function testLaunch(manifest: PackageManifest): Launch {
    const test = manifest.scripts['test'];
    return test !== undefined && test.trim() !== NPM_INIT_TEST ? { script: 'test' } : { nodeTest: true };
}

/**
 * Returns the debug configuration of `launch`, named `name`: js-debug's `node` type, so a breakpoint in a `.ts` file
 * stops there (Node.js replaces the types with spaces, so lines and columns do not move and no source map is needed),
 * in every process the launch starts (an npm script's `node` included); the installed `node`, which also runs npm, by
 * its script, so no platform's `npm` wrapper is in the way; its `PATH`, so a script's `node` is the same one whatever
 * the terminal's shell puts first; npm without its banner and its own error lines, so the program's output is all there
 * is; the project root as the working directory; and the integrated terminal, the one place a program can read what
 * the student types.
 */
export function debugConfiguration(name: string, launch: Launch, toolchain: NodeToolchain): DebugConfiguration {
    const base: DebugConfiguration = {
        type: 'node',
        request: 'launch',
        name,
        cwd: '${workspaceFolder}',
        runtimeExecutable: toolchain.node,
        env: { ...toolchain.env },
        console: 'integratedTerminal',
        skipFiles: ['<node_internals>/**'],
    };
    const { args, program } = commandOf(launch, toolchain);
    return program !== undefined ? { ...base, program: `\${workspaceFolder}/${program}` } : { ...base, runtimeArgs: args };
}

/**
 * Returns the task that runs `launch` without the debugger, labelled `label`, in the project at `root` (a `file:`
 * URI): the installed `node` started directly (no shell, so no quoting differs between platforms) with its `PATH`, in
 * the project root, in a terminal shared with the task's next run and cleared for it.
 *
 * Tests run so, not under js-debug: Node.js runs every test file in its own process, and with an inspector attached it
 * runs them one at a time, and js-debug's bootloader reports an error in the runner's own process, which has none.
 */
export function taskOf(label: string, launch: Launch, toolchain: NodeToolchain, root: string): ProcessTaskConfiguration {
    const { args, program } = commandOf(launch, toolchain);
    return {
        type: 'process',
        label,
        _scope: root,
        command: toolchain.node,
        args: program !== undefined ? [program] : args,
        options: { cwd: '${workspaceFolder}', env: { ...toolchain.env } },
        presentation: { reveal: RevealKind.Always, focus: false, panel: PanelKind.Shared, clear: true, echo: false, showReuseMessage: false },
        problemMatcher: [],
    };
}

/** Returns what `node` is given for `launch`: the program, relative to the project root, or else the arguments. */
function commandOf(launch: Launch, toolchain: NodeToolchain): { readonly args: string[]; readonly program?: string } {
    if ('script' in launch) {
        return { args: [toolchain.npmCli, 'run', launch.script, '--silent'] };
    }
    if ('program' in launch) {
        return { args: [], program: launch.program };
    }
    return { args: ['--test'] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
