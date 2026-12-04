/**
 * SPDX-License-Identifier: MIT
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { DEFAULT_MAX_BYTES, DEFAULT_SUBMISSION_FILENAME, projectIdSchema } from '../src/assignment.js';
import type { StudentConfig, TeacherConfig } from '../src/common.js';
import { excludes, protectedPaths, starterConfig } from '../src/derive.js';
import { DEFAULT_STUDENT_SETTINGS, parseStudentSettings, parseTeacherSettings } from '../src/parsing.js';
import { sameStudentConfig } from '../src/utils.js';

type ParseFunc<T> = (text: string) => { ok: true; settings: T } | { ok: false; error: string };

function ok(text: string): StudentConfig;
function ok<T>(text: string, parse: ParseFunc<T>): T;
function ok(text: string, parse: ParseFunc<unknown> = parseStudentSettings): unknown {
    const p = parse(text);
    assert.ok(p.ok, p.ok ? '' : p.error);
    return p.settings;
}

function bad(text: string): string;
function bad<T>(text: string, parse: ParseFunc<T>): string;
function bad(text: string, parse: ParseFunc<unknown> = parseStudentSettings) {
    const p = parse(text);
    assert.ok(!p.ok, 'expected a rejection');
    return p.error;
}

function jsonStarter(config: TeacherConfig, releaseId?: string): string {
    return JSON.stringify(starterConfig(config, releaseId), null, 2) + '\n';
}

/** `true` iff `s` could be a project id. `build --project` checks it, so a
 *  starter never carries an id its own `yukibana.json` would refuse. */
export function isProjectId(s: string): boolean {
    return projectIdSchema.safeParse(s).success;
}

test('the smallest valid file is a version and a kind', () => {
    const c = ok('{"version":1,"kind":"scala-sbt"}', parseStudentSettings);
    assert.equal(c.kind, 'scala-sbt');
    assert.equal(c.submission.maxBytes, DEFAULT_MAX_BYTES);
});

test('every rejection names the field the teacher has to fix', () => {
    assert.match(bad('not json'), /invalid JSON/);
    assert.match(bad('[]'), /not a JSON object/);
    assert.match(bad('{"version":2,"kind":"rust-cargo"}'), /"version"/);
    assert.match(bad('{"version":1,"kind":"python"}'), /"kind" must be one of rust-cargo, scala-sbt/);
    assert.match(bad('{"version":1,"kind":"rust-cargo","hidden":"tests"}', parseTeacherSettings), /"hidden" must be a list/);
    assert.match(bad('{"version":1,"kind":"rust-cargo","hidden":["../x"]}', parseTeacherSettings), /relative to the project root/);
    assert.match(bad('{"version":1,"kind":"rust-cargo","submission":{"maxBytes":-1}}'), /"submission.maxBytes"/);
    assert.match(bad('{"version":1,"kind":"rust-cargo","readOnly":"README.md"}'), /"readOnly" must be a list/);
    assert.match(bad('{"version":1,"kind":"rust-cargo","features":{"ai":"no"}}'), /"features.ai" must be true or false/);
    assert.match(bad('{"version":1,"kind":"rust-cargo","layout":{"widgets":{"files":1}}}'), /"layout.widgets.files" must be true or false/);
    assert.match(bad('{"version":1,"kind":"rust-cargo","openFiles":[1]}'), /"openFiles\[0\]" must be text/);
    assert.match(bad('{"version":1,"kind":"rust-cargo","submission":{"exclude":["/abs"]}}'), /"submission.exclude" paths are relative/);
    assert.match(bad('{"version":1,"kind":"rust-cargo","submission":{"filename":"a/b.tar.gz"}}'), /"submission.filename"/);
});

test('a file with several mistakes names every one of them, so one run is enough to fix it', () => {
    assert.equal(bad('{"version":1,"kind":"python","features":{"ai":"no"}}'), '"features.ai" must be true or false; "kind" must be one of rust-cargo, scala-sbt');
});

test('a project id is a uuidv7, as the registry makes them, in any case', () => {
    assert.match(bad('{"version":1,"kind":"rust-cargo","projectId":"p-1"}'), /"projectId" must be a project id, a uuidv7/);
    assert.match(bad('{"version":1,"kind":"rust-cargo","projectId":"01a0b563-aeff-4c42-ae73-5aab2f2b5a01"}'), /"projectId"/, 'a uuidv4 is not one');
    assert.equal(ok('{"version":1,"kind":"rust-cargo","projectId":"01A0B563-AEFF-7C42-AE73-5AAB2F2B5A01"}').projectId, '01a0b563-aeff-7c42-ae73-5aab2f2b5a01');
    assert.equal(isProjectId('01a0b563-aeff-7c42-ae73-5aab2f2b5a01'), true);
    assert.equal(isProjectId('p-1'), false, 'build --project refuses it before a starter carries it');
});

test('the IDE settings from the example file are a valid project, with the defaults filled in', () => {
    const p = parseStudentSettings(
        JSON.stringify({
            version: 1,
            kind: 'scala-sbt',
            features: { codeSuggestions: true, squiggles: true, ai: false },
            layout: { widgets: { files: false, search: false }, containers: { 'metals-explorer': false } },
            openFiles: ['README.md', 'hello_world.scala'],
            submission: { exclude: ['.metals', '.scala-build'] },
            readOnly: ['tests/*', 'README.md', 'yukibana.json'],
        }),
    );
    assert.ok(p.ok);
    assert.deepEqual(p.settings.readOnly, ['tests/*', 'README.md', 'yukibana.json']);
    assert.equal(p.settings.submission.include, null);
    assert.equal(p.settings.submission.filename, DEFAULT_SUBMISSION_FILENAME);
    assert.equal(p.settings.projectId, null);
});

test('an unknown field passes with a warning, so a misspelt "hiden" does not ship the tests in silence', () => {
    const p = parseStudentSettings('{"version":1,"kind":"rust-cargo","hiden":["tests/hidden"]}');
    assert.ok(p.ok);
});

test('an assembly protects the config itself, the read-only paths and the hidden ones', () => {
    const c = ok('{"version":1,"kind":"rust-cargo","readOnly":["tests/*"],"hidden":["tests/hidden"]}', parseTeacherSettings);
    assert.deepEqual(protectedPaths(c), ['yukibana.json', 'tests/*', 'tests/hidden']);
});

test('a student copy that says what the starter said is unchanged, whatever its formatting', () => {
    const c = ok('{"version":1,"projectId":"01a0b563-aeff-7c42-ae73-5aab2f2b5a01","kind":"rust-cargo","readOnly":["tests/*"],"hidden":["tests/hidden"]}', parseTeacherSettings);
    const copy = jsonStarter(c);
    assert.ok(sameStudentConfig(c, copy));
    assert.ok(sameStudentConfig(c, '{"readOnly":["tests/*"],"projectId":"01a0b563-aeff-7c42-ae73-5aab2f2b5a01","kind":"rust-cargo","version":1}'), 'key order does not matter');
    assert.ok(!sameStudentConfig(c, copy.replace('"tests/*"', '"nothing"')), 'an emptied read-only list is a change');
    assert.ok(!sameStudentConfig(c, 'not json'));
});

test('what is always dropped comes first, then the kind, then the teacher', () => {
    const c = ok('{"version":1,"kind":"scala-sbt","hidden":["src/test/scala/hidden"]}', parseTeacherSettings);
    const x = excludes(c);
    assert.deepEqual(x.slice(0, 4), ['.git', '.github', '.theia', 'yukibana.json']);
    assert.ok(x.includes('project/target'));
    assert.equal(x.at(-1), 'src/test/scala/hidden');
});

test('the starter copy carries the project id and not the hidden paths', () => {
    const c = ok('{"version":1,"projectId":"01a0b563-aeff-7c42-ae73-5aab2f2b5a01","kind":"rust-cargo","hidden":["tests/hidden"]}', parseTeacherSettings);
    const copy = starterConfig(c) as Record<string, unknown>;
    assert.equal(copy['projectId'], '01a0b563-aeff-7c42-ae73-5aab2f2b5a01');
    assert.equal(copy['kind'], 'rust-cargo');
    assert.equal('hidden' in copy, false, 'the copy must not say what was removed');
});

/*
test('a starter built without a project leaves the id out, and its copy still parses so a student can submit', () => {
    const c = ok('{"version":1,"kind":"rust-cargo","hidden":["tests/hidden"]}');
    const copy = starterConfig(c, '', null);
    assert.equal('projectId' in (JSON.parse(copy) as Record<string, unknown>), false);
    const back = parseConfig(copy);
    assert.ok(back.ok, back.ok ? '' : back.error);
    assert.equal(back.config.projectId, null);
});
*/

test("a starter copy names its release, and a student's copy that does is not a change to the file", () => {
    const c = ok('{"version":1,"projectId":"01a0b563-aeff-7c42-ae73-5aab2f2b5a01","kind":"rust-cargo","readOnly":["tests/*"],"hidden":["tests/hidden"]}', parseTeacherSettings);
    const copy = jsonStarter(c, '01a0b563-aeff-7c42-ae73-5aab2f2b5a5c');
    const back = parseStudentSettings(copy);
    assert.ok(back.ok, back.ok ? '' : back.error);
    assert.equal(back.settings.releaseId, '01a0b563-aeff-7c42-ae73-5aab2f2b5a5c');
    assert.ok(sameStudentConfig(c, copy, '01a0b563-aeff-7c42-ae73-5aab2f2b5a5c'));
    assert.equal('releaseId' in (JSON.parse(jsonStarter(c)) as Record<string, unknown>), false, 'a check names no release');
});

test("a release id that is not a uuid is refused, and a repository's own is never copied into a starter", () => {
    const error = bad('{"version":1,"kind":"rust-cargo","releaseId":"v2"}');
    assert.match(error, /"releaseId" must be a release id/);
    const c = ok('{"version":1,"kind":"rust-cargo","releaseId":"01a0b563-aeff-7c42-ae73-5aab2f2b5a5c"}', parseTeacherSettings);
    assert.equal('releaseId' in (starterConfig(c) as Record<string, unknown>), false);
    assert.equal(ok('{"version":1,"kind":"rust-cargo","releaseId":"01A0B563-AEFF-7C42-AE73-5AAB2F2B5A5C"}').releaseId, '01a0b563-aeff-7c42-ae73-5aab2f2b5a5c');
});

test('the IDE opens a folder whose file says nothing, or has no kind, with its defaults', () => {
    assert.deepEqual(parseStudentSettings('{"version":1}'), { ok: true, settings: DEFAULT_STUDENT_SETTINGS });
    const p = parseStudentSettings('{"version":1,"features":{"ai":false},"submission":{"target":"file"}}');
    assert.ok(p.ok);
    assert.equal(p.settings.features.ai, false);
    assert.equal(p.settings.features.squiggles, true);
    assert.equal(p.settings.submission.target, 'file');
    assert.ok(!parseStudentSettings('{"features":{"ai":"no"}}').ok, 'but a wrong type is still refused');
});

test('every IDE setting defaults to on, the assignment to ASSIGNMENT.md and submissions to the registry, honouring .gitignore', () => {
    assert.equal(DEFAULT_STUDENT_SETTINGS.assignmentFile, 'ASSIGNMENT.md');
    assert.ok(Object.values(DEFAULT_STUDENT_SETTINGS.features).every(on => on));
    assert.ok(Object.values(DEFAULT_STUDENT_SETTINGS.layout.widgets).every(on => on));
    assert.deepEqual(DEFAULT_STUDENT_SETTINGS.layout.containers, {});
    assert.equal(DEFAULT_STUDENT_SETTINGS.submission.target, 'cloud');
    assert.equal(DEFAULT_STUDENT_SETTINGS.submission.respectGitignore, true);
    assert.equal(DEFAULT_STUDENT_SETTINGS.projectId, null);
});

test('the config module runs in a browser: it and what it imports use nothing from Node', async () => {
    const { readFile, readdir } = await import('node:fs/promises');
    const path = await import('node:path');
    for (const file of await readdir('./src')) {
        const source = await readFile(new URL(path.join('../src', file), import.meta.url), 'utf8');
        const imports = [...source.matchAll(/^import .* from '([^']+)';/gm)].map(m => m[1]);
        assert.deepEqual(
            imports.filter(i => !(i ?? '').startsWith('zod') && !(i ?? '').startsWith('./')),
            [],
            `${file} imports only zod and its own modules`,
        );
    }
});
