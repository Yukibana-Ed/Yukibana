// Checks what the import of Papers and Light (scripts/import-monorepo.sh) must leave changed, so that a rerun on newer
// commits cannot silently bring back something written for the old repositories. The script runs it after re-applying
// its hand edits, and ci.yml's plan job on every pull request. Every finding fails it.
//
//   node .github/scripts/import-check.mts [--light <commit>]     # from the repository root
//
// It fails, naming file and line or step:
// - on a line of Papers' workflows (.github/workflows/papers-*.yml) that only made sense in Yukibana-Ed/papers: a
//   guard on that repository, the root's setup action instead of papers-setup, the environments `production` and
//   `preview` (the cloud's here), or a working directory outside papers/ (workflowFindings);
// - on what Papers' workflows and actions (.github/actions/papers-*) do outside papers/: a path filter that matches no
//   tracked file, a local `uses:` that names nothing, a hashFiles() or an artifact's or cache's path outside papers/, a
//   `run:` step that runs outside papers/ and is not in ROOT_STEPS (structureFindings);
// - on a file left under papers/.github/ other than its scripts/, which GitHub never reads there (treeFindings);
// - with --light, on a file of that Light commit outside what the import places (lightTreeFindings).
// With --light it also reports what the import dropped from Light's root files by keeping ours (.gitignore,
// .github/dependabot.yml): Light's lines and update entries that ours lacks, for a person to carry over or let go. The
// import script itself fails when those files changed upstream since the previous import (--accept-root-changes).
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { mapping, readYaml, type Yaml } from './yaml.mts';

/** Something the import left that names the old repositories' arrangement: where, and what. */
export interface Finding {
    /** The file, relative to the repository root. */
    readonly file: string;
    /** Where in it: a line (counted from 1), a job and step, or empty for the whole file. */
    readonly at: string;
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
        const at = String(i + 1);
        const trimmed = raw.trim();
        if (trimmed === '' || trimmed.startsWith('#')) {
            continue;
        }
        const indent = raw.search(/\S/);
        if (environment !== -1 && indent <= environment) {
            environment = -1;
        }
        if (/Yukibana-Ed\/papers'/i.test(raw)) {
            findings.push({ file, at, what: 'a guard on Yukibana-Ed/papers, which here is Yukibana-Ed/Yukibana' });
        }
        if (/\.\/\.github\/actions\/setup(?![\w-])/.test(raw)) {
            findings.push({ file, at, what: "the root's setup action, where Papers' is ./.github/actions/papers-setup" });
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
            findings.push({ file, at, what: `the environment ${value}, which is the cloud's: Papers' is papers-${value}` });
        }
        if (name === 'working-directory' && !value.startsWith('${{') && value !== 'papers' && !value.startsWith('papers/')) {
            findings.push({ file, at, what: `the working directory ${JSON.stringify(value)}, outside papers/` });
        }
    }
    return findings;
}

/** A `run:` step of a Papers workflow that runs outside papers/ on purpose, by workflow, job and step name, and why. */
export interface RootStep {
    readonly file: string;
    readonly job: string;
    readonly step: string;
    readonly why: string;
}

/**
 * The steps of Papers' workflows that may run, or put an artifact, outside papers/. Each must still exist: an entry
 * that names no step is a finding, so the list cannot outlive what it excuses.
 */
export const ROOT_STEPS: readonly RootStep[] = [
    { file: '.github/workflows/papers-deploy.yml', job: 'deploy', step: 'Not older than the last deploy', why: 'gh api only, before the checkout' },
    { file: '.github/workflows/papers-engine-wasm.yml', job: 'years', step: 'Years', why: 'reads papers/packages/<package>/upstream.json by its path' },
    { file: '.github/workflows/papers-preview.yml', job: 'find', step: 'Find the build', why: 'gh api only, no checkout' },
    { file: '.github/workflows/papers-preview.yml', job: 'upload', step: 'Take the bundles', why: 'copies the bundles into papers/apps/<app>/ by their paths' },
    { file: '.github/workflows/papers-preview.yml', job: 'upload', step: 'Upload the previews', why: 'runs wrangler in papers/apps/<app> by its path' },
    { file: '.github/workflows/papers-preview.yml', job: 'upload', step: 'Comment the URLs', why: 'gh api only' },
    ...['papers-engine-wasm.yml', 'papers-typst-wasm.yml'].flatMap(f => [
        { file: `.github/workflows/${f}`, job: 'same', step: 'Fetch both archives', why: 'no checkout: the downloaded archives are all the job has' },
        { file: `.github/workflows/${f}`, job: 'same', step: 'Compare', why: 'no checkout: compares the downloaded archives' },
        { file: `.github/workflows/${f}`, job: 'release', step: 'Fetch the archive', why: 'no checkout: the downloaded archive is all the job has' },
        { file: `.github/workflows/${f}`, job: 'release', step: 'Publish', why: 'no checkout: gh release only' },
    ]),
    { file: '.github/workflows/papers-engine-wasm.yml', job: 'same', step: 'Compare with the release', why: 'no checkout: gh release only' },
];

/** Returns the regular expression of a GitHub path filter `pattern` (`*`, `**`, `?`, `+`, `[…]`; no leading `!`). */
export function globToRegExp(pattern: string): RegExp {
    let source = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern.charAt(i);
        if (c === '*' && pattern.charAt(i + 1) === '*') {
            source += '.*';
            i++;
        } else if (c === '*') {
            source += '[^/]*';
        } else if (c === '?' || c === '+') {
            source += c;
        } else if (c === '[') {
            const end = pattern.indexOf(']', i + 1);
            source += end === -1 ? '\\[' : pattern.slice(i, end + 1);
            i = end === -1 ? i : end;
        } else {
            source += c.replace(/[.^${}()|\\/]/g, '\\$&');
        }
    }
    return new RegExp(`^${source}$`);
}

/** Whether `value` is a path under papers/, an expression (`${{ … }}`), or outside the checkout (`/…`, `~/…`). */
function papersOrElsewhere(value: string): boolean {
    return value === 'papers' || value.startsWith('papers/') || value.startsWith('${{') || value.startsWith('/') || value.startsWith('~/');
}

/** Every string in `value`, with where it is (`jobs.build.steps[2].run`). */
function strings(value: Yaml, where: string): [string, string][] {
    if (typeof value === 'string') {
        return [[where, value]];
    }
    if (Array.isArray(value)) {
        return value.flatMap((v, i) => strings(v, `${where}[${i}]`));
    }
    const map = mapping(value);
    return map === undefined ? [] : Object.entries(map).flatMap(([k, v]) => strings(v, where === '' ? k : `${where}.${k}`));
}

/** The `hashFiles()` arguments in `text` that are quoted literals, without their quotes. */
function hashFilesLiterals(text: string): string[] {
    return [...text.matchAll(/hashFiles\(([^)]*)\)/g)].flatMap(m => [...(m[1] ?? '').matchAll(/'((?:[^']|'')*)'/g)].map(a => (a[1] ?? '').replaceAll("''", "'")));
}

/** The local target a `uses: ./…` names, as a tracked file: a workflow itself, an action's action.yml or action.yaml. */
function resolves(uses: string, tracked: ReadonlySet<string>): boolean {
    const target = path.posix.normalize(uses.slice(2)).replace(/\/$/, '');
    return tracked.has(target) || tracked.has(`${target}/action.yml`) || tracked.has(`${target}/action.yaml`);
}

/** The steps of a job or a composite action, each a mapping. */
function stepsOf(value: Yaml | undefined): { [key: string]: Yaml }[] {
    return Array.isArray(value)
        ? value.flatMap(s => {
              const step = mapping(s);
              return step === undefined ? [] : [step];
          })
        : [];
}

/** The `working-directory` of a `defaults: run:` mapping, if any. */
function defaultDirectory(holder: { [key: string]: Yaml } | undefined): string | undefined {
    const value = mapping(mapping(holder?.['defaults'])?.['run'])?.['working-directory'];
    return typeof value === 'string' ? value : undefined;
}

/**
 * Returns what the Papers workflow or composite action `file` (its path from the repository root; an action when it
 * ends in action.yml or action.yaml) with this `text` does outside papers/, given the repository's tracked files
 * (`git ls-files`) and the steps that may (`allowed`); in the order of the file. A file this reader cannot read is one
 * finding saying why.
 *
 * Promises: a finding for
 * - each entry of an event's `paths` or `paths-ignore` (without a leading `!`) that matches no tracked file, as GitHub
 *   matches it (globToRegExp);
 * - each `uses: ./…`, of a job or a step, that names no tracked workflow or action;
 * - each quoted argument of a `hashFiles()` anywhere in the file that is not under papers/;
 * - each line of the `path` of an actions/upload-artifact, download-artifact, cache, cache/restore or cache/save step
 *   (a download without one: the workspace) that is not under papers/, an expression, or outside the checkout (`/…`,
 *   `~/…`);
 * - each `run:` step whose working directory (the step's, else its job's `defaults`, else the workflow's) is not
 *   papers/ or under it, or `${{ runner.temp }}` or under it; in an action, the step's own, as a composite action's
 *   steps take no defaults;
 * - in an action, each pnpm/setup step whose `working-directory` input is not under papers/ (it reads package.json,
 *   and keys its cache on the lockfile, there);
 * except that the step and artifact rules pass a step of `allowed` (same file, job and step name).
 */
export function structureFindings(file: string, text: string, tracked: ReadonlySet<string>, allowed: readonly RootStep[] = ROOT_STEPS): Finding[] {
    let doc: { [key: string]: Yaml } | undefined;
    try {
        doc = mapping(readYaml(text));
    } catch (e) {
        return [{ file, at: '', what: `not read: ${e instanceof Error ? e.message : String(e)}` }];
    }
    if (doc === undefined) {
        return [{ file, at: '', what: 'not a mapping' }];
    }
    const findings: Finding[] = [];
    const action = /\/action\.ya?ml$/.test(file);
    const files = [...tracked];

    const on = mapping(doc['on']);
    for (const [event, settings] of Object.entries(on ?? {})) {
        for (const filter of ['paths', 'paths-ignore']) {
            const patterns = mapping(settings)?.[filter];
            for (const p of Array.isArray(patterns) ? patterns : []) {
                const written = typeof p === 'string' ? p : JSON.stringify(p);
                const pattern = written.replace(/^!/, '');
                const glob = globToRegExp(pattern);
                if (!files.some(f => glob.test(f))) {
                    findings.push({ file, at: `on.${event}.${filter}`, what: `${JSON.stringify(written)} matches no tracked file` });
                }
            }
        }
    }

    for (const [where, value] of strings(doc, '')) {
        for (const literal of hashFilesLiterals(value)) {
            const target = literal.replace(/^!/, '');
            if (!target.startsWith('papers/')) {
                findings.push({ file, at: where, what: `hashFiles(${JSON.stringify(literal)}), outside papers/` });
            }
        }
    }

    const jobs: [string, { [key: string]: Yaml } | undefined][] = action
        ? [['', mapping(doc['runs'])]]
        : Object.entries(mapping(doc['jobs']) ?? {}).map(([id, job]) => [id, mapping(job)]);
    const workflowDirectory = defaultDirectory(doc);
    for (const [id, job] of jobs) {
        const jobUses = job?.['uses'];
        if (typeof jobUses === 'string' && jobUses.startsWith('./') && !resolves(jobUses, tracked)) {
            findings.push({ file, at: `jobs.${id}`, what: `uses ${jobUses}, which is no tracked workflow` });
        }
        const jobDirectory = defaultDirectory(job) ?? workflowDirectory;
        for (const [i, step] of stepsOf(job?.['steps']).entries()) {
            const name = typeof step['name'] === 'string' ? step['name'] : undefined;
            const at = `${action ? 'runs' : `jobs.${id}`}.steps[${i}]${name === undefined ? '' : ` (${name})`}`;
            const excused = name !== undefined && allowed.some(a => a.file === file && a.job === id && a.step === name);
            const uses = typeof step['uses'] === 'string' ? step['uses'] : '';
            const inputs = mapping(step['with']);
            if (uses.startsWith('./') && !resolves(uses, tracked)) {
                findings.push({ file, at, what: `uses ${uses}, which is no tracked action` });
            }
            const transfer = /^actions\/(upload-artifact|download-artifact|cache|cache\/restore|cache\/save)@/.exec(uses);
            if (transfer !== null && !excused) {
                const given = inputs?.['path'];
                const paths =
                    typeof given === 'string'
                        ? given
                              .split('\n')
                              .map(l => l.trim())
                              .filter(l => l !== '')
                        : [];
                if (paths.length === 0) {
                    findings.push({ file, at, what: `${transfer[1]} with no path: the workspace's root` });
                }
                for (const p of paths.filter(l => !papersOrElsewhere(l.replace(/^!/, '')))) {
                    findings.push({ file, at, what: `${transfer[1]} path ${JSON.stringify(p)}, outside papers/` });
                }
            }
            if (action && uses.startsWith('pnpm/setup@')) {
                const dir = inputs?.['working-directory'];
                if (typeof dir !== 'string' || !(dir === 'papers' || dir.startsWith('papers/'))) {
                    findings.push({ file, at, what: "pnpm/setup without working-directory papers: it reads the root's package.json and keys its cache on the root's lockfile" });
                }
            }
            if (step['run'] === undefined || excused) {
                continue;
            }
            const own = step['working-directory'];
            const directory = typeof own === 'string' ? own : action ? undefined : jobDirectory;
            const inside = directory !== undefined && (directory === 'papers' || directory.startsWith('papers/') || /^\$\{\{\s*runner\.temp\s*\}\}(\/|$)/.test(directory));
            if (!inside) {
                findings.push({
                    file,
                    at,
                    what: `runs in ${directory === undefined ? "the workspace's root" : JSON.stringify(directory)}, outside papers/ (ROOT_STEPS lists the steps that may)`,
                });
            }
        }
    }
    return findings;
}

/**
 * Returns a finding for each entry of `allowed` that names no step of the workflows `texts` (by file), so that the
 * allowlist names only steps that exist.
 */
export function staleRootSteps(texts: ReadonlyMap<string, string>, allowed: readonly RootStep[] = ROOT_STEPS): Finding[] {
    return allowed
        .filter(a => {
            const text = texts.get(a.file);
            const job = text === undefined ? undefined : mapping(mapping(mapping(readYaml(text))?.['jobs'])?.[a.job]);
            return !stepsOf(job?.['steps']).some(s => s['name'] === a.step);
        })
        .map(a => ({ file: a.file, at: `jobs.${a.job}`, what: `ROOT_STEPS names a step ${JSON.stringify(a.step)} that is not there` }));
}

/** Returns a finding for each tracked file under papers/.github/ other than its scripts/: GitHub reads none there. */
export function treeFindings(tracked: readonly string[]): Finding[] {
    return tracked
        .filter(f => f.startsWith('papers/.github/') && !f.startsWith('papers/.github/scripts/'))
        .map(file => ({ file, at: '', what: 'left under papers/.github/, where GitHub never reads it: scripts/import-monorepo.sh must move it or drop it' }));
}

/**
 * The files of Light's tree that the import places: light/ is Light's, its workflows and two actions are the root's,
 * and the root files are the ones scripts/import-monorepo.sh merges, keeps ours of, drops or moves to light/.
 */
const LIGHT_PLACED: readonly RegExp[] = [
    /^light\//,
    /^\.github\/workflows\/light-[^/]+\.yml$/,
    /^\.github\/actions\/(once|light-swift-toolchain)\//,
    /^(README\.md|\.gitignore|\.gitattributes|CLAUDE\.md|flake\.nix|flake\.lock|\.envrc|\.github\/dependabot\.yml)$/,
];

/** Returns a finding for each file of Light's tree (`git ls-tree -r --name-only <commit>`) that the import does not place. */
export function lightTreeFindings(files: readonly string[]): Finding[] {
    return files
        .filter(f => !LIGHT_PLACED.some(p => p.test(f)))
        .map(file => ({ file, at: '', what: "a file of Light's outside light/, its light-*.yml workflows, its two actions and the root files the import handles" }));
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

/** Returns every finding for the repository at `root`, whose tracked files are `tracked`: see the file's head. */
export function repositoryFindings(root: string, tracked: readonly string[]): Finding[] {
    const set = new Set(tracked);
    const read = (dir: string, keep: (f: string) => boolean) =>
        readdirSync(path.join(root, dir))
            .filter(keep)
            .toSorted()
            .map(f => `${dir}/${f}`);
    const workflows = read('.github/workflows', f => f.startsWith('papers-'));
    const actions = read('.github/actions', f => f.startsWith('papers-')).map(d => (set.has(`${d}/action.yaml`) ? `${d}/action.yaml` : `${d}/action.yml`));
    const texts = new Map([...workflows, ...actions].map(f => [f, readFileSync(path.join(root, f), 'utf8')]));
    const findings: Finding[] = [];
    for (const f of workflows) {
        if (!f.endsWith('.yml')) {
            findings.push({ file: f, at: '', what: 'a Papers workflow named other than papers-<name>.yml' });
        }
    }
    for (const [f, text] of texts) {
        if (workflows.includes(f)) {
            findings.push(...workflowFindings(f, text));
        }
        findings.push(...structureFindings(f, text, set));
    }
    return [...findings, ...staleRootSteps(texts), ...treeFindings(tracked)];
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
    const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
    const findings = repositoryFindings(
        root,
        git('ls-files', '-z')
            .split('\0')
            .filter(f => f !== ''),
    );
    if (light !== undefined) {
        findings.push(
            ...lightTreeFindings(
                git('ls-tree', '-r', '-z', '--name-only', light)
                    .split('\0')
                    .filter(f => f !== ''),
            ),
        );
        const show = (file: string) => git('show', `${light}:${file}`);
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
    for (const f of findings) {
        process.stderr.write(`${f.file}${f.at === '' ? '' : `:${f.at}`}: ${f.what}\n`);
    }
    if (findings.length > 0) {
        process.stderr.write(`import-check: ${findings.length} findings: what the import left still names the old repositories' arrangement\n`);
        process.exit(1);
    }
    process.stdout.write("import-check: Papers' workflows and actions, papers/.github and Light's tree are this repository's\n");
}
