/**
 * SPDX-License-Identifier: MIT
 */
import { expect, test } from 'vitest';
import { debugConfiguration, manifestOf, runLaunch, taskOf, testLaunch } from './launch-configurations';

const toolchain = { version: '24.22.1', node: '/t/bin/node', npmCli: '/t/lib/node_modules/npm/bin/npm-cli.js', env: { PATH: '/t/bin:/usr/bin' } };

test("Run starts package.json's start script, else its main, else src/main.ts", () => {
    expect(runLaunch(manifestOf('{"main":"./src/app.ts","scripts":{"start":"node src/server.ts"}}'))).toEqual({ script: 'start' });
    expect(runLaunch(manifestOf('{"main":"./src/app.ts"}'))).toEqual({ program: 'src/app.ts' });
    expect(runLaunch(manifestOf('{"main":"index.ts","scripts":{"start":"  "}}'))).toEqual({ program: 'index.ts' });
    expect(runLaunch(manifestOf('{"name":"x"}'))).toEqual({ program: 'src/main.ts' });
    expect(runLaunch(manifestOf('{"main":""}'))).toEqual({ program: 'src/main.ts' });
    expect(runLaunch(manifestOf('{ not json'))).toEqual({ program: 'src/main.ts' });
    expect(runLaunch(manifestOf('["start"]'))).toEqual({ program: 'src/main.ts' });
    expect(runLaunch(manifestOf(undefined))).toEqual({ program: 'src/main.ts' });
});

test("Run Tests starts package.json's test script, else node --test, as it does for the one npm init writes", () => {
    expect(testLaunch(manifestOf('{"scripts":{"test":"vitest run"}}'))).toEqual({ script: 'test' });
    expect(testLaunch(manifestOf('{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}'))).toEqual({ nodeTest: true });
    expect(testLaunch(manifestOf('{"scripts":{"test":42}}'))).toEqual({ nodeTest: true });
    expect(testLaunch(manifestOf(undefined))).toEqual({ nodeTest: true });
});

test('a program runs with the installed node, in the terminal, from the project root', () => {
    expect(debugConfiguration('Run', { program: 'src/main.ts' }, toolchain)).toEqual({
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

test("an npm script runs with the installed node running npm's own script, quietly", () => {
    const configuration = debugConfiguration('Test', { script: 'test' }, toolchain);
    expect(configuration.runtimeExecutable).toBe('/t/bin/node');
    expect(configuration['runtimeArgs']).toEqual(['/t/lib/node_modules/npm/bin/npm-cli.js', 'run', 'test', '--silent']);
    expect(configuration['program']).toBeUndefined();
});

test('the tests run as a task, the installed node started directly with its PATH, in the project root', () => {
    const task = taskOf('Tests', { script: 'test' }, toolchain, 'file:///p');
    expect(task).toMatchObject({
        type: 'process',
        label: 'Tests',
        _scope: 'file:///p',
        command: '/t/bin/node',
        args: ['/t/lib/node_modules/npm/bin/npm-cli.js', 'run', 'test', '--silent'],
        options: { cwd: '${workspaceFolder}', env: { PATH: '/t/bin:/usr/bin' } },
    });
    expect(taskOf('Tests', { nodeTest: true }, toolchain, 'file:///p').args).toEqual(['--test']);
    expect(taskOf('Run', { program: 'src/main.ts' }, toolchain, 'file:///p').args).toEqual(['src/main.ts']);
});
