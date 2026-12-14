// Checks what the import of Papers and Light (scripts/import-monorepo.sh) must leave changed, so that a rerun on newer
// commits cannot silently bring back a line written for the old repositories. The script runs it after re-applying its
// hand edits, and ci.yml's plan job on every pull request.
//
//   node .github/scripts/import-check.mts [--light <commit>]     # from the repository root
//
// It fails, naming file and line, on anything in Papers' workflows (.github/workflows/papers-*.yml) that only made sense
// in Yukibana-Ed/papers: a guard on that repository, the root's setup action instead of papers-setup, the environments
// `production` and `preview` (the cloud's here), or a working directory outside papers/. With --light, it also reports
// what the import dropped from Light's root files by keeping ours (.gitignore, .github/dependabot.yml): Light's lines
// and update entries that ours lacks, for a person to carry over or let go. Those are reported, never a failure.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** Something in a Papers workflow that names the old repository's arrangement: where, and what. */
export interface Finding {
    /** The workflow's path, relative to the repository root. */
    readonly file: string;
    /** The line, counted from 1. */
    readonly line: number;
    /** What is wrong, as a clause for a person. */
    readonly what: string;
}

/** The environments that are the cloud's here; Papers' are `papers-production` and `papers-preview`. */
const CLOUD_ENVIRONMENTS: ReadonlySet<string> = new Set(['production', 'preview']);

/** Returns `value` without the quotes around it and without a trailing comment. */
function scalar(value: string): string {
    return value
        .replace(/\s+#.*$/, '')
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2');
}

/**
 * Returns what in the Papers workflow `file` (its path, relative to the repository root) with this `text` names the old
 * repository's arrangement, in the order of its lines; none when there is nothing.
 *
 * Promises: a finding for every line, comments aside, that
 * - names `Yukibana-Ed/papers'` (a repository guard, `github.repository == 'Yukibana-Ed/papers'`, any case),
 * - uses `./.github/actions/setup` (the root's setup action, not `./.github/actions/papers-setup`),
 * - sets an environment `production` or `preview`, as `environment: <name>` or as the `name:` of an `environment:` mapping,
 * - sets a `working-directory` other than `papers` or one under `papers/` (an expression, `${{ … }}`, is left alone).
 */
export function workflowFindings(file: string, text: string): Finding[] {
    const findings: Finding[] = [];
    const lines = text.split('\n');
    // The indentation of the `environment:` mapping being read, or -1 outside one.
    let environment = -1;
    for (const [i, raw] of lines.entries()) {
        const line = i + 1;
        const trimmed = raw.trim();
        if (trimmed === '' || trimmed.startsWith('#')) {
            continue;
        }
        const indent = raw.search(/\S/);
        if (environment !== -1 && indent <= environment) {
            environment = -1;
        }
        if (/Yukibana-Ed\/papers'/i.test(raw)) {
            findings.push({ file, line, what: 'a guard on Yukibana-Ed/papers, which here is Yukibana-Ed/Yukibana' });
        }
        if (/\.\/\.github\/actions\/setup(?![\w-])/.test(raw)) {
            findings.push({ file, line, what: "the root's setup action, where Papers' is ./.github/actions/papers-setup" });
        }
        const key = /^\s*(?:-\s+)?([\w-]+):(.*)$/.exec(raw);
        if (key === null) {
            continue;
        }
        const name = key[1] ?? '';
        const value = scalar(key[2] ?? '');
        if (name === 'environment' && value === '') {
            environment = indent;
        } else if ((name === 'environment' || (name === 'name' && environment !== -1)) && CLOUD_ENVIRONMENTS.has(value)) {
            findings.push({ file, line, what: `the environment ${value}, which is the cloud's: Papers' is papers-${value}` });
        }
        if (name === 'working-directory' && !value.startsWith('${{') && value !== 'papers' && !value.startsWith('papers/')) {
            findings.push({ file, line, what: `the working directory ${JSON.stringify(value)}, outside papers/` });
        }
    }
    return findings;
}

/** Returns a .gitignore line as rules are compared: without a leading `**` and slash, or a trailing slash. */
function ignoreRule(line: string): string {
    return line
        .trim()
        .replace(/^\*\*\//, '')
        .replace(/\/$/, '');
}

/**
 * Returns the rules of the .gitignore `theirs` that `ours` lacks, as `theirs` writes them, in its order: a rule is a
 * line other than a blank or a comment, and two rules are one when they differ only by a leading `**` and slash, or a
 * trailing slash (`node_modules/` is ours' `**` slash `node_modules`). Promises nothing about patterns that ignore the same files written otherwise; a person reads the report.
 */
export function missingIgnores(theirs: string, ours: string): string[] {
    const rule = (l: string) => l.trim() !== '' && !l.trim().startsWith('#');
    const have = new Set(ours.split('\n').filter(rule).map(ignoreRule));
    return theirs
        .split('\n')
        .filter(rule)
        .filter(l => !have.has(ignoreRule(l)))
        .map(l => l.trim());
}

/**
 * Returns the update entries of the Dependabot configuration `text`, as `<package-ecosystem> <directory>`, one for each
 * directory of an entry (`directory:` or a flow sequence `directories: [...]`), in their order.
 *
 * - Requires: the file writes each entry as a block sequence item starting `- package-ecosystem:`, with `directory:` or
 *   `directories:` among its keys, as Dependabot's documentation does. Enforced: an entry with neither throws.
 */
export function dependabotEntries(text: string): string[] {
    const entries: string[] = [];
    let ecosystem: string | undefined;
    let directories: string[] | undefined;
    const close = () => {
        if (ecosystem === undefined) {
            return;
        }
        if (directories === undefined) {
            throw new Error(`dependabot.yml: the ${ecosystem} entry has no directory or directories`);
        }
        entries.push(...directories.map(d => `${ecosystem} ${d}`));
    };
    for (const raw of text.split('\n')) {
        const start = /^\s*-\s+package-ecosystem:(.*)$/.exec(raw);
        if (start !== null) {
            close();
            ecosystem = scalar(start[1] ?? '');
            directories = undefined;
            continue;
        }
        const one = /^\s+directory:(.*)$/.exec(raw);
        if (one !== null && ecosystem !== undefined) {
            directories = [scalar(one[1] ?? '')];
        }
        const many = /^\s+directories:\s*\[(.*)\]\s*(?:#.*)?$/.exec(raw);
        if (many !== null && ecosystem !== undefined) {
            directories = (many[1] ?? '').split(',').map(scalar);
        }
    }
    close();
    return entries;
}

/**
 * Returns the update entries (`<package-ecosystem> <directory>`) of the Dependabot configuration `theirs` that `ours`
 * does not cover, in their order. An entry of ours covers one of theirs with the same ecosystem and directory, or whose
 * directory is a glob (`/.github/actions/*`) matching it.
 */
export function missingDependabotEntries(theirs: string, ours: string): string[] {
    const have = dependabotEntries(ours).map(e => {
        const [ecosystem = '', directory = ''] = e.split(' ');
        const glob = new RegExp(`^${directory.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);
        return { ecosystem, glob };
    });
    return dependabotEntries(theirs).filter(e => {
        const [ecosystem = '', directory = ''] = e.split(' ');
        return !have.some(h => h.ecosystem === ecosystem && h.glob.test(directory));
    });
}

/** Returns the findings for every `.github/workflows/papers-*.yml` under `root`, by file name, then line. */
export function papersWorkflowFindings(root: string): Finding[] {
    const dir = path.join(root, '.github/workflows');
    return readdirSync(dir)
        .filter(f => f.startsWith('papers-') && f.endsWith('.yml'))
        .toSorted()
        .flatMap(f => workflowFindings(`.github/workflows/${f}`, readFileSync(path.join(dir, f), 'utf8')));
}

if (import.meta.main) {
    const args = process.argv.slice(2);
    const at = args.indexOf('--light');
    const light = at === -1 ? undefined : args[at + 1];
    if (args.length !== (at === -1 ? 0 : 2) || (at !== -1 && (light === undefined || light.startsWith('-')))) {
        process.stderr.write('usage: node .github/scripts/import-check.mts [--light <commit>]\n');
        process.exit(2);
    }
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    if (light !== undefined) {
        const show = (file: string) => execFileSync('git', ['show', `${light}:${file}`], { cwd: root, encoding: 'utf8' });
        const reports: [string, string[]][] = [
            ['.gitignore', missingIgnores(show('.gitignore'), readFileSync(path.join(root, '.gitignore'), 'utf8'))],
            ['.github/dependabot.yml', missingDependabotEntries(show('.github/dependabot.yml'), readFileSync(path.join(root, '.github/dependabot.yml'), 'utf8'))],
        ];
        for (const [file, missing] of reports) {
            process.stdout.write(
                missing.length === 0
                    ? `import-check: ${file}: ours has everything Light's has\n`
                    : `import-check: ${file}: Light's has what ours lacks (carry it over, or let it go):\n${missing.map(m => `    ${m}\n`).join('')}`,
            );
        }
    }
    const findings = papersWorkflowFindings(root);
    for (const f of findings) {
        process.stderr.write(`${f.file}:${f.line}: ${f.what}\n`);
    }
    if (findings.length > 0) {
        process.stderr.write(`import-check: ${findings.length} lines of Papers' workflows still name the old repository's arrangement\n`);
        process.exit(1);
    }
    process.stdout.write("import-check: Papers' workflows name this repository's arrangement\n");
}
