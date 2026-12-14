import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { dependabotEntries, missingDependabotEntries, missingIgnores, papersWorkflowFindings, workflowFindings } from './import-check.mts';

describe("Papers' workflows", () => {
    test("this repository's name no line of the old repository's arrangement", () => {
        expect(papersWorkflowFindings(path.resolve(import.meta.dirname, '../..'))).toEqual([]);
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
        expect(workflowFindings('papers-x.yml', text).map(f => f.line)).toEqual([3, 5, 8, 10, 18]);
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
