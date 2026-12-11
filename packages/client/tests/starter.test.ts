import { readArchive, type Entry } from '@yukibana/client';
import { parseStudentSettings, parseTeacherSettings, type StudentConfig } from '@yukibana/config';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'vitest';
import { manifestProblems, planStarter, planTeacher } from '../src/starter.js';

const text = (s: string) => new TextEncoder().encode(s);
const file = (path: string, body: string): Entry => ({ path, type: 'file', mode: 0o644, mtime: 1, data: text(body) });
const dir = (path: string): Entry => ({ path, type: 'dir', mode: 0o755, mtime: 1, data: new Uint8Array(0) });

/** The client's fixture repository, a real pax tarball as GitHub makes one,
 *  without its wrapper directory (`org-repo-sha/`), so its paths are those of
 *  a checkout on disk. */
async function fixture(): Promise<Entry[]> {
    const bytes = readFileSync(createRequire(import.meta.url).resolve('@yukibana/fixtures/repo.tar.gz'));
    const entries = await readArchive(new Uint8Array(bytes));
    return entries.flatMap(e => {
        const slash = e.path.indexOf('/');
        return slash < 0 ? [] : [{ ...e, path: e.path.slice(slash + 1) }];
    });
}

type ParseFunc<T> = (json: string) => { ok: true; settings: T } | { ok: false; error: string };

function ok(json: string): StudentConfig;
function ok<T>(json: string, parse: ParseFunc<T>): T;
function ok(json: string, parse: ParseFunc<unknown> = parseStudentSettings): unknown {
    const p = parse(json);
    assert.ok(p.ok, p.ok ? '' : p.error);
    return p.settings;
}

test('the starter keeps the sources and drops the hidden tests, the CI, the build output and the history', async () => {
    const plan = planStarter(await fixture(), 'calc', '01a0b563-aeff-7c42-ae73-5aab2f2b5a01', null);
    assert.deepEqual(plan.problems, []);
    const paths = plan.entries.map(e => e.path);
    assert.equal(paths[0], 'calc', 'the folder comes first');
    assert.ok(paths.includes('calc/Cargo.toml'));
    assert.ok(paths.includes('calc/src/lib.rs'));
    assert.ok(paths.includes('calc/tests/public.rs'));
    assert.ok(paths.includes('calc/run.sh'));
    assert.ok(!paths.some(p => p.includes('tests/hidden')), 'nothing hidden');
    assert.ok(!paths.some(p => p.includes('.github')), 'no CI');
    assert.ok(!paths.some(p => p.includes('target')), 'no build output');
    assert.deepEqual(plan.hidden, ['tests/hidden/secret.rs']);
});

test('the starter carries its own yukibana.json with the project id and without the hidden list', async () => {
    const plan = planStarter(await fixture(), 'calc', '01a0b563-aeff-7c42-ae73-5aab2f2b5a01', null);
    const cfg = plan.entries.find(e => e.path === 'calc/yukibana.json');
    assert.ok(cfg);
    const parsed = ok(new TextDecoder().decode(cfg.data));
    assert.equal(parsed.projectId, '01a0b563-aeff-7c42-ae73-5aab2f2b5a01');
    assert.equal('hidden' in parsed, false);
    assert.equal(plan.entries.filter(e => e.path.endsWith('yukibana.json')).length, 1, 'the original is not also there');
});

test('a repository without the contract, or with a broken one, is a failed build with a reason', () => {
    const none = planStarter([file('Cargo.toml', '')], 'x', 'p', null);
    assert.deepEqual(none.problems, ['yukibana.source.json is missing at the repository root']);
    assert.equal(none.entries.length, 0);
    const broken = planStarter([file('yukibana.source.json', '{"version":1,"kind":"cobol"}')], 'x', 'p', null);
    assert.match(broken.problems[0] ?? '', /"kind"/);
});

test('hidden paths that match nothing are a problem: a typo would otherwise ship the tests', () => {
    const plan = planStarter(
        [file('yukibana.json', '{"version":1,"kind":"rust-cargo","hidden":["test/hiden"]}'), file('Cargo.toml', ''), dir('tests/hidden'), file('tests/hidden/s.rs', '')],
        'x',
        'p',
        null,
    );
    assert.equal(plan.problems.length, 1);
    assert.match(plan.problems[0] ?? '', /nothing in the repository matches/);
});

test('a symlink pointing out of the tree is refused; one inside is kept', () => {
    const link = (path: string, target: string): Entry => ({ path, type: 'symlink', mode: 0o777, mtime: 1, data: new Uint8Array(0), linkTarget: target });
    const plan = planStarter(
        [
            file('yukibana.json', '{"version":1,"kind":"scala-sbt"}'),
            file('build.sbt', ''),
            link('docs/readme', '../README.md'),
            link('escape', '../../etc/passwd'),
            link('abs', '/etc/passwd'),
        ],
        'x',
        'p',
        null,
    );
    assert.equal(plan.problems.length, 2);
    assert.ok(plan.entries.some(e => e.path === 'x/docs/readme'));
    assert.ok(!plan.entries.some(e => e.path === 'x/escape'));
});

test("the IDE's own state is in neither archive: everything it needs is declared in yukibana.json", () => {
    const tree = [
        file('yukibana.json', '{"version":1,"kind":"scala-sbt","readOnly":["README.md"]}'),
        file('build.sbt', ''),
        dir('.theia'),
        file('.theia/settings.json', '{}'),
        dir('.metals'),
        file('.metals/x', ''),
    ];
    const plan = planStarter(tree, 'x', 'p', null);
    assert.deepEqual(plan.problems, []);
    assert.ok(!plan.entries.some(e => e.path.includes('.theia') || e.path.includes('.metals')));
    assert.ok(plan.config);
    const teacher = planTeacher(tree, 'x', plan.config);
    assert.ok(!teacher.some(e => e.path.includes('.theia') || e.path.includes('.metals')));
    assert.ok(teacher.some(e => e.path === 'x/yukibana.json'));
});

test("the starter's yukibana.json names the release it will be published as", async () => {
    const plan = planStarter(await fixture(), 'calc', '01a0b563-aeff-7c42-ae73-5aab2f2b5a01', '01a0b563-aeff-7c42-ae73-5aab2f2b5a5c');
    const cfg = plan.entries.find(e => e.path === 'calc/yukibana.json');
    assert.ok(cfg);
    assert.equal(ok(new TextDecoder().decode(cfg.data)).releaseId, '01a0b563-aeff-7c42-ae73-5aab2f2b5a5c');
});

test('a Cargo.toml that names a hidden path is a problem, not a surprise later', () => {
    const c = ok('{"version":1,"kind":"rust-cargo","hidden":["tests/hidden"]}', parseTeacherSettings);
    const files: Record<string, string> = {
        'Cargo.toml': '[package]\nname = "x"\n[[test]]\nname = "secret"\npath = "tests/hidden/secret.rs"\n',
    };
    const problems = manifestProblems(c, p => files[p]);
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /tests\/hidden\/secret.rs/);
    assert.deepEqual(
        manifestProblems(c, () => undefined),
        ['Cargo.toml is missing at the repository root'],
    );
    assert.deepEqual(
        manifestProblems(c, p => (p === 'Cargo.toml' ? '[package]\nname = "x"\n' : undefined)),
        [],
    );
});

test('a workspace member that is hidden is a problem too', () => {
    const c = ok('{"version":1,"kind":"rust-cargo","hidden":["grader"]}', parseTeacherSettings);
    const cargo = '[workspace]\nmembers = ["app", "grader"]\n';
    const problems = manifestProblems(c, p => (p === 'Cargo.toml' ? cargo : undefined));
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /workspace member "grader"/);
});

test('an npm project needs a package.json that names no hidden path, and a tsconfig whose files name none', () => {
    const c = ok('{"version":1,"kind":"typescript-node","hidden":["tests/hidden"]}', parseTeacherSettings);
    assert.deepEqual(
        manifestProblems(c, () => undefined),
        ['package.json is missing at the repository root'],
    );
    assert.deepEqual(
        manifestProblems(c, p => (p === 'package.json' ? '{ "name": ' : undefined)),
        ['package.json is not valid JSON'],
    );
    const fine = '{"name":"calc","type":"module","scripts":{"start":"node src/main.ts","test":"node --test"}}';
    assert.deepEqual(
        manifestProblems(c, p => (p === 'package.json' ? fine : undefined)),
        [],
    );
    const named = '{"name":"calc","scripts":{"test":"node --test tests/public.test.ts ./tests/hidden/grading.test.ts"}}';
    const problems = manifestProblems(c, p => (p === 'package.json' ? named : undefined));
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /package.json names the hidden path "tests\/hidden\/grading.test.ts"/);
    const tsconfig = '{\n  // comments are allowed\n  "files": ["src/main.ts", "tests/hidden/grading.test.ts",],\n}';
    const listed = manifestProblems(c, p => ({ 'package.json': fine, 'tsconfig.json': tsconfig })[p]);
    assert.deepEqual(listed, ['tsconfig.json lists the hidden file "tests/hidden/grading.test.ts" in "files"']);
});

test('a page served by Vite needs vite, and its index.html unless a vite.config may move it, whatever library it draws with', () => {
    const c = ok('{"version":1,"kind":"typescript-web"}', parseTeacherSettings);
    const sketch = '{"name":"sketch","devDependencies":{"vite":"7.1.0","typescript":"5.9.0"},"dependencies":{"p5":"2.0.0"}}';
    assert.deepEqual(
        manifestProblems(c, p => ({ 'package.json': sketch, 'index.html': '<!doctype html>' })[p]),
        [],
    );
    const three = '{"name":"scene","devDependencies":{"vite":"8.0.0"},"dependencies":{"three":"0.180.0"}}';
    assert.deepEqual(
        manifestProblems(c, p => ({ 'package.json': three, 'vite.config.ts': "export default { root: 'web' };" })[p]),
        [],
    );
    assert.deepEqual(
        manifestProblems(c, p => ({ 'package.json': '{"name":"sketch","dependencies":{"p5":"2.0.0"}}' })[p]),
        ['index.html is missing at the repository root: Vite serves the page from it', 'package.json does not depend on vite, which the IDE serves the page with'],
    );
});

test("an npm project's installed packages and build output are in no archive", () => {
    const tree = [
        file('yukibana.json', '{"version":1,"kind":"typescript-node"}'),
        file('package.json', '{"name":"calc"}'),
        file('src/main.ts', ''),
        dir('node_modules'),
        file('node_modules/typescript/package.json', '{}'),
        dir('dist'),
        file('dist/main.js', ''),
        file('tsconfig.tsbuildinfo', '{}'),
    ];
    const plan = planStarter(tree, 'x', 'p', null);
    assert.deepEqual(plan.problems, []);
    assert.ok(plan.entries.some(e => e.path === 'x/src/main.ts'));
    assert.ok(!plan.entries.some(e => e.path.includes('node_modules') || e.path.includes('dist') || e.path.endsWith('.tsbuildinfo')));
    assert.ok(plan.config);
    assert.ok(!planTeacher(tree, 'x', plan.config).some(e => e.path.includes('node_modules')));
});
