import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
    dependabotEntries,
    globToRegExp,
    lightTreeFindings,
    missingDependabotEntries,
    missingIgnores,
    repositoryFindings,
    staleRootSteps,
    structureFindings,
    treeFindings,
    workflowFindings,
} from './import-check.mts';

describe("Papers' workflows", () => {
    test("this repository's Papers workflows, actions, papers/.github and Light's tree pass", () => {
        const root = path.resolve(import.meta.dirname, '../..');
        const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
            .split('\0')
            .filter(f => f !== '');
        expect(repositoryFindings(root, tracked)).toEqual([]);
    });

    test('a guard on the old repository, the root setup action, a cloud environment and a directory outside papers/ are found', () => {
        const text = [
            'jobs:',
            '  deploy:',
            "    if: github.repository == 'Yukibana-Ed/papers'",
            "    # A comment naming 'Yukibana-Ed/papers' and ./.github/actions/setup is not a finding.",
            '    environment: production',
            '    defaults:',
            '      run:',
            '        working-directory: apps/web',
            '    steps:',
            '      - uses: ./.github/actions/setup',
            '      - uses: ./.github/actions/papers-setup',
            '      - run: pnpm build',
            '        working-directory: papers/apps/web',
            '      - run: ls',
            '        working-directory: ${{ runner.temp }}',
            '  preview:',
            '    environment:',
            "      name: 'preview'",
            '      url: https://example.com',
            '    name: production',
            '  fine:',
            '    environment: papers-production',
            '    defaults:',
            '      run:',
            '        working-directory: papers',
        ].join('\n');
        expect(workflowFindings('papers-x.yml', text).map(f => f.at)).toEqual(['3', '5', '8', '10', '18']);
    });
});

describe("what Papers' workflows and actions do outside papers/", () => {
    const tracked = new Set([
        'papers/package.json',
        'papers/apps/web/src/app.ts',
        'papers/pnpm-lock.yaml',
        '.github/workflows/papers-ci.yml',
        '.github/workflows/papers-engine-wasm.yml',
        '.github/actions/papers-setup/action.yml',
        '.github/actions/setup/action.yml',
    ]);

    test('a new workflow written for the old repository fails on its paths, its local uses, its hashFiles, its artifacts and its run steps', () => {
        // As a new upstream workflow arrives: moved to papers-<name>.yml, with nothing prefixed.
        const text = [
            'name: New',
            'on:',
            '  push:',
            '    paths:',
            "      - 'apps/**'",
            '      - papers/apps/**',
            "      - '!papers/**/*.md'",
            '  pull_request:',
            '    paths-ignore: [docs/**]',
            'permissions: {}',
            'jobs:',
            '  build:',
            '    runs-on: ubuntu-24.04',
            '    steps:',
            '      - uses: actions/checkout@v7',
            '      - uses: ./.github/actions/papers-lint',
            '      - uses: ./.github/actions/papers-setup',
            '      - name: Build',
            '        run: pnpm build',
            '      - name: In the app',
            '        working-directory: apps/web',
            '        run: pnpm test',
            '      - name: Cache',
            '        uses: actions/cache@v6',
            '        with:',
            '          path: |',
            '            ~/.cargo/registry/',
            '            apps/web/.cache',
            "          key: x-${{ hashFiles('pnpm-lock.yaml', 'papers/pnpm-lock.yaml') }}",
            '      - name: Report',
            '        uses: actions/upload-artifact@v7',
            '        with:',
            '          path: ${{ runner.temp }}/report',
            '      - name: Fetch',
            '        uses: actions/download-artifact@v8',
            '  call:',
            '    uses: ./.github/workflows/engine-wasm.yml',
            '  fine:',
            '    runs-on: ubuntu-24.04',
            '    defaults:',
            '      run:',
            '        working-directory: papers',
            '    steps:',
            '      - run: pnpm test',
            '      - run: ls',
            '        working-directory: ${{ runner.temp }}/out',
        ].join('\n');
        expect(structureFindings('.github/workflows/papers-new.yml', text, tracked, []).map(f => `${f.at}: ${f.what}`)).toEqual([
            'on.push.paths: "apps/**" matches no tracked file',
            'on.push.paths: "!papers/**/*.md" matches no tracked file',
            'on.pull_request.paths-ignore: "docs/**" matches no tracked file',
            'jobs.build.steps[5].with.key: hashFiles("pnpm-lock.yaml"), outside papers/',
            'jobs.build.steps[1]: uses ./.github/actions/papers-lint, which is no tracked action',
            "jobs.build.steps[3] (Build): runs in the workspace's root, outside papers/ (ROOT_STEPS lists the steps that may)",
            'jobs.build.steps[4] (In the app): runs in "apps/web", outside papers/ (ROOT_STEPS lists the steps that may)',
            'jobs.build.steps[5] (Cache): cache path "apps/web/.cache", outside papers/',
            "jobs.build.steps[7] (Fetch): download-artifact with no path: the workspace's root",
            'jobs.call: uses ./.github/workflows/engine-wasm.yml, which is no tracked workflow',
        ]);
    });

    test('a step of ROOT_STEPS may run at the root, and an entry naming no step is a finding', () => {
        const text = ['on: workflow_dispatch', 'jobs:', '  find:', '    runs-on: x', '    steps:', '      - name: Ask', '        run: gh api x'].join('\n');
        const allowed = [
            { file: '.github/workflows/papers-x.yml', job: 'find', step: 'Ask', why: 'gh api only' },
            { file: '.github/workflows/papers-x.yml', job: 'find', step: 'Gone', why: 'was there once' },
        ];
        expect(structureFindings('.github/workflows/papers-x.yml', text, tracked, allowed)).toEqual([]);
        expect(structureFindings('.github/workflows/papers-x.yml', text, tracked, [])).toHaveLength(1);
        expect(staleRootSteps(new Map([['.github/workflows/papers-x.yml', text]]), allowed).map(f => f.what)).toEqual(['ROOT_STEPS names a step "Gone" that is not there']);
    });

    test("a Papers action's run steps take no defaults, and its pnpm/setup must work in papers/", () => {
        const text = [
            'name: Set up',
            'runs:',
            '  using: composite',
            '  steps:',
            '    - uses: pnpm/setup@731dfb6463bbd11c11fd0ee11fe00ed0e36d48a1 # v3.2.0',
            '      with:',
            '        install: false',
            '    - name: Headers',
            '      shell: bash',
            '      run: pnpm dlx node-gyp install',
            '    - uses: pnpm/setup@731dfb6463bbd11c11fd0ee11fe00ed0e36d48a1 # v3.2.0',
            '      with:',
            '        working-directory: papers',
        ].join('\n');
        expect(structureFindings('.github/actions/papers-setup/action.yml', text, tracked, []).map(f => f.at)).toEqual(['runs.steps[0]', 'runs.steps[1] (Headers)']);
    });

    test('a workflow the reader cannot read is a finding, not a pass', () => {
        expect(structureFindings('.github/workflows/papers-x.yml', 'on: &a push\njobs: {}\n', tracked, [])).toEqual([
            { file: '.github/workflows/papers-x.yml', at: '', what: 'not read: line 1: an anchor, alias, tag or flow mapping: on: &a push' },
        ]);
    });

    test('path filters match as GitHub matches them', () => {
        expect(globToRegExp('papers/**').test('papers/apps/web/x.ts')).toBe(true);
        expect(globToRegExp('papers/*').test('papers/apps/x')).toBe(false);
        expect(globToRegExp('papers/packages/*-wasm/**').test('papers/packages/typst-wasm/build.sh')).toBe(true);
        expect(globToRegExp('.github/workflows/papers-ci.yml').test('.github/workflows/papers-ciXyml')).toBe(false);
    });
});

describe('the trees the import leaves', () => {
    test('a file left under papers/.github/ other than scripts/ fails: a .yaml workflow, a new action, CODEOWNERS, a template', () => {
        const tracked = [
            'papers/.github/scripts/check-workers.mjs',
            'papers/.github/workflows/new.yaml',
            'papers/.github/actions/lint/action.yml',
            'papers/.github/CODEOWNERS',
            'papers/.github/ISSUE_TEMPLATE/bug.md',
            'papers/README.md',
        ];
        expect(treeFindings(tracked).map(f => f.file)).toEqual(tracked.slice(1, 5));
    });

    test("a file of Light's outside what the import places fails: a new root file, workflow or action", () => {
        const files = [
            'light/app/package.json',
            '.github/workflows/light-ci.yml',
            '.github/actions/once/action.yml',
            '.github/actions/light-swift-toolchain/action.yml',
            'README.md',
            '.gitignore',
            '.gitattributes',
            'CLAUDE.md',
            'flake.nix',
            'flake.lock',
            '.envrc',
            '.github/dependabot.yml',
            'pnpm-workspace.yaml',
            '.github/workflows/deploy.yml',
            '.github/workflows/light-ci.yaml',
            '.github/actions/setup/action.yml',
            '.github/CODEOWNERS',
            'docs/light.md',
        ];
        expect(lightTreeFindings(files).map(f => f.file)).toEqual(files.slice(12));
    });
});

describe("Light's root files that ours replaced", () => {
    test('a .gitignore rule ours lacks is reported, one written otherwise is not', () => {
        const theirs = '# deps\nnode_modules/\n.env\n.cache/\n\n.direnv/\n';
        const ours = '**/node_modules\n.env\n# direnv\n.direnv/\n';
        expect(missingIgnores(theirs, ours)).toEqual(['.cache/']);
    });

    test('a Dependabot entry is covered by the same ecosystem and directory, or a glob of ours', () => {
        const ours = ['updates:', '  - package-ecosystem: npm', '    directory: /', '  - package-ecosystem: github-actions', '    directories: [/, /.github/actions/*]'].join('\n');
        const theirs = [
            'updates:',
            '  - package-ecosystem: github-actions',
            '    directory: /',
            '  - package-ecosystem: github-actions',
            "    directory: '/.github/actions/once'",
            '  - package-ecosystem: npm',
            '    directory: /light',
            '  - package-ecosystem: docker',
            '    directory: /',
        ].join('\n');
        expect(dependabotEntries(ours)).toEqual(['npm /', 'github-actions /', 'github-actions /.github/actions/*']);
        expect(missingDependabotEntries(theirs, ours)).toEqual(['npm /light', 'docker /']);
    });

    test('an entry without a directory is an error, not an entry of none', () => {
        expect(() => dependabotEntries('updates:\n  - package-ecosystem: npm\n    schedule:\n      interval: weekly\n')).toThrow(/npm entry/);
    });
});
