/**
 * SPDX-License-Identifier: MIT
 */
import { expect, test } from 'vitest';
import { mainOf, runConfiguration, testConfiguration } from './launch-configurations';

const toolchain = { version: '24.22.1', node: '/t/bin/node', path: '/t/bin:/usr/bin' };

test("the program is package.json's main, else src/main.ts", () => {
    expect(mainOf('{"main":"./src/app.ts"}')).toBe('src/app.ts');
    expect(mainOf('{"main":"index.ts"}')).toBe('index.ts');
    expect(mainOf('{"name":"x"}')).toBe('src/main.ts');
    expect(mainOf('{"main":""}')).toBe('src/main.ts');
    expect(mainOf('{ not json')).toBe('src/main.ts');
    expect(mainOf(undefined)).toBe('src/main.ts');
});

test('Run launches the program with the installed node, in the terminal, from the project root', () => {
    expect(runConfiguration('src/main.ts', toolchain)).toEqual({
        type: 'node',
        request: 'launch',
        name: 'Run',
        program: '${workspaceFolder}/src/main.ts',
        cwd: '${workspaceFolder}',
        runtimeExecutable: '/t/bin/node',
        env: { PATH: '/t/bin:/usr/bin' },
        console: 'integratedTerminal',
        skipFiles: ['<node_internals>/**'],
    });
});

test('Run Tests is node --test, with no program', () => {
    const config = testConfiguration(toolchain);
    expect(config.runtimeArgs).toEqual(['--test']);
    expect(config['program']).toBeUndefined();
    expect(config.runtimeExecutable).toBe('/t/bin/node');
});
