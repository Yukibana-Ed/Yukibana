/**
 * SPDX-License-Identifier: MIT
 */
import { existsSync, readdirSync, readFileSync } from 'fs';
import * as path from 'path';
import { expect, test } from 'vitest';
import { NODE_VERSION } from './node-distribution';

// Versions written in more than one place, by hand: an update of one is an update of all, or this fails.
const repository = path.resolve(__dirname, '..', '..', '..', '..', '..', '..');
const templates = path.join(repository, 'templates');

function json(file: string): Record<string, unknown> {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
}

function devDependency(file: string, name: string): string | undefined {
    const declared = json(file)['devDependencies'];
    const version: unknown = typeof declared === 'object' && declared !== null ? Reflect.get(declared, name) : undefined;
    return typeof version === 'string' ? version : undefined;
}

/** Every `package.json` of a TypeScript project in the repository: the templates' and the end-to-end tests' own. */
const projects = [
    ...readdirSync(templates, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => path.join(templates, entry.name, 'package.json')),
    path.join(repository, 'ide', 'e2e', 'resources-typescript-node', 'package.json'),
].filter(file => existsSync(file));

test("the Node.js the IDE installs is the repository's own", () => {
    const devEngines = json(path.join(repository, 'package.json'))['devEngines'];
    expect(devEngines).toMatchObject({ runtime: { name: 'node', version: NODE_VERSION } });
});

test("every project's @types/node describes the major release of Node.js the IDE installs, and all the same one", () => {
    expect(projects.length).toBeGreaterThanOrEqual(3);
    const versions = new Set(projects.map(file => devDependency(file, '@types/node')));
    expect(versions.size).toBe(1);
    const [version] = versions;
    expect(version?.split('.')[0]).toBe(NODE_VERSION.split('.')[0]);
});

// The IDE's TypeScript service is a built-in plugin, downloaded by the IDE's build: without it there is nothing to compare.
const bundled = path.join(repository, 'ide', 'plugins', 'vscode.typescript-language-features', 'extension', 'deps', 'typescript', 'package.json');
test.skipIf(!existsSync(bundled))("the templates' TypeScript is the one the IDE's TypeScript service carries, so `npm run check` agrees with the editor", () => {
    const version = json(bundled)['version'];
    for (const file of projects.filter(project => project.startsWith(templates))) {
        expect(devDependency(file, 'typescript'), file).toBe(version);
    }
});
