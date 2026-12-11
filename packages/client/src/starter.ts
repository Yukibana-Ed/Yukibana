/** From a repository snapshot to the archive a student downloads.
 *
 *  Pure: entries in, entries out, plus what was removed and what was wrong.
 *  The builder (`build.ts`) reads the tree and writes the archives; this is
 *  the part worth testing in a table.
 */

import type { Entry } from '@yukibana/client';
import { CONFIG_FILE, parseTeacherSettings, SRC_CONFIG_FILE, type TeacherConfig } from '@yukibana/config';
import { buildOutput, excludes, IDE_STATE, starterConfig } from '@yukibana/config/derive';
import { matcher } from './lib/glob.js';
import { escapes } from './lib/paths.js';

/** What `planStarter` makes of a snapshot: the starter's entries, what was hidden, and what was wrong.
 *  The build may proceed iff `problems` is empty; `config` is null only when `problems` says why. */
export interface Plan {
    /** What goes in the starter, under `folder/`, a directory entry first. */
    readonly entries: readonly Entry[];
    /** Paths dropped because `yukibana.json` hid them (not the always-dropped
     *  ones: those are noise in a log). For the staff log. */
    readonly hidden: readonly string[];
    /** The parsed contract, when it parsed. */
    readonly config: TeacherConfig | null;
    /** Reasons the build should fail, in sentences. Empty means build. */
    readonly problems: readonly string[];
    /** Things worth saying that do not stop the build, in sentences. */
    readonly warnings: readonly string[];
}

/** Returns the starter for `snapshot`, whose paths are relative to the
 *  repository root.
 *
 *  Every entry is inside one folder named `folder`, so `tar -x` creates a
 *  single folder. Clients unpack that folder's contents and ignore its
 *  name, which therefore promises nothing, not even the project's slug.
 *  `projectId` and `releaseId` are written into the starter's
 *  `yukibana.json`. */
export function planStarter(snapshot: readonly Entry[], folder: string, projectId: string, releaseId: string | null): Plan {
    const byPath = new Map(snapshot.map(e => [e.path, e] as const));
    let configEntry: Entry | undefined;
    // Try yukibana.json for backwards compatibility
    for (const fn of [SRC_CONFIG_FILE, CONFIG_FILE]) {
        configEntry = byPath.get(fn);
        if (configEntry !== undefined && configEntry.type === 'file') {
            break;
        }
    }
    if (configEntry === undefined || configEntry.type !== 'file') {
        return { entries: [], hidden: [], config: null, problems: [`${SRC_CONFIG_FILE} is missing at the repository root`], warnings: [] };
    }
    const parsed = parseTeacherSettings(new TextDecoder().decode(configEntry.data));
    if (!parsed.ok) return { entries: [], hidden: [], config: null, problems: [parsed.error], warnings: [] };
    const config = parsed.settings;

    const read = (path: string): string | undefined => {
        const e = byPath.get(path);
        return e !== undefined && e.type === 'file' ? new TextDecoder().decode(e.data) : undefined;
    };
    const problems = manifestProblems(config, read);

    const dropAlways = matcher(excludes({ ...config, hidden: [] }));
    const dropHidden = matcher(config.hidden);
    const hidden: string[] = [];
    const mtime = Math.max(0, ...snapshot.map(e => e.mtime));
    const entries: Entry[] = [{ path: folder, type: 'dir', mode: 0o755, mtime, data: new Uint8Array(0) }];
    for (const e of snapshot) {
        if (dropAlways(e.path)) continue;
        if (dropHidden(e.path)) {
            if (e.type !== 'dir') hidden.push(e.path);
            continue;
        }
        if (e.type === 'symlink' && e.linkTarget !== undefined && escapes(e.path, e.linkTarget)) {
            problems.push(`${e.path} is a symlink out of the repository (${e.linkTarget})`);
            continue;
        }
        entries.push({ ...e, path: `${folder}/${e.path}` });
    }
    entries.push({
        path: `${folder}/${CONFIG_FILE}`,
        type: 'file',
        mode: 0o644,
        mtime,
        data: new TextEncoder().encode(JSON.stringify(starterConfig(config, releaseId ?? undefined, projectId), null, 2) + '\n'),
    });
    if (config.hidden.length > 0 && hidden.length === 0) {
        problems.push(`"hidden" names ${config.hidden.join(', ')} but nothing in the repository matches; check the paths`);
    }
    return { entries, hidden, config, problems, warnings: [] };
}

/** The teacher archive: the whole project as it is, hidden tests and the
 *  original `yukibana.json` included, minus the history, the IDE's state
 *  and the build output. Staff download it to see exactly what a release was built from,
 *  and an assembly takes the read-only and hidden files from it; students
 *  never can. */
export function planTeacher(snapshot: readonly Entry[], folder: string, config: TeacherConfig): Entry[] {
    const drop = matcher(['.git', IDE_STATE, ...buildOutput(config.kind)]);
    const mtime = Math.max(0, ...snapshot.map(e => e.mtime));
    const entries: Entry[] = [{ path: folder, type: 'dir', mode: 0o755, mtime, data: new Uint8Array(0) }];
    for (const e of snapshot) {
        if (drop(e.path)) continue;
        entries.push({ ...e, path: `${folder}/${e.path}` });
    }
    return entries;
}

/** Returns the ways a repository defeats the starter: a build manifest that names a
 *  hidden path. Deleting the file would then leave a manifest pointing at
 *  nothing, and the starter would not build. For now the rule is that hidden
 *  tests must be auto-discovered; rewriting manifests is the per-kind
 *  extension point this function will grow into. `read` returns a file's
 *  text by path, or undefined. */
export function manifestProblems(config: TeacherConfig, read: (path: string) => string | undefined): string[] {
    const hidden = matcher(config.hidden);
    const problems: string[] = [];
    if (config.kind === 'rust-cargo') {
        const cargo = read('Cargo.toml');
        if (cargo === undefined) {
            problems.push('Cargo.toml is missing at the repository root');
            return problems;
        }
        for (const m of cargo.matchAll(/\bpath\s*=\s*"([^"]+)"/g)) {
            const p = m[1] ?? '';
            if (hidden(p)) problems.push(`Cargo.toml names the hidden path "${p}"; hidden tests must be auto-discovered`);
        }
        const members = /\bmembers\s*=\s*\[([^\]]*)\]/.exec(cargo);
        if (members) {
            for (const m of (members[1] ?? '').matchAll(/"([^"]+)"/g)) {
                const p = m[1] ?? '';
                if (hidden(p)) problems.push(`Cargo.toml lists the hidden workspace member "${p}"`);
            }
        }
    } else if (config.kind === 'typescript-node' || config.kind === 'typescript-web') {
        problems.push(...npmProblems(config.kind, read, hidden));
    } else {
        if (read('build.sbt') === undefined) problems.push('build.sbt is missing at the repository root');
    }
    return problems;
}

/** The manifest checks of an npm project (`typescript-node`, `typescript-web`): a `package.json` that parses, names
 *  no hidden path in any of its strings (a script running `node --test tests/hidden/a.test.ts`, say), and a
 *  `tsconfig.json` whose `files` names none either, since TypeScript reports a listed file that is missing. A
 *  `typescript-web` page (p5.js or any other library) is served by Vite, so it also needs `vite` among its
 *  dependencies, as the IDE runs the project's own Vite, never one of its own, and the page Vite serves
 *  (`index.html`) unless a `vite.config` may put it elsewhere. Hidden tests must be found by `node
 *  --test`'s own patterns (`**\/*.test.ts` and the like) or by a glob, never by name. */
function npmProblems(kind: 'typescript-node' | 'typescript-web', read: (path: string) => string | undefined, hidden: (path: string) => boolean): string[] {
    const problems: string[] = [];
    const text = read('package.json');
    if (text === undefined) return ['package.json is missing at the repository root'];
    let manifest: unknown;
    try {
        manifest = JSON.parse(text);
    } catch {
        return ['package.json is not valid JSON'];
    }
    for (const value of stringsOf(manifest)) {
        for (const word of value.split(/[\s"'=]+/)) {
            const path = word.replace(/^\.\//, '');
            if (path !== '' && hidden(path)) problems.push(`package.json names the hidden path "${path}"; hidden tests must be auto-discovered`);
        }
    }
    const tsconfig = read('tsconfig.json');
    if (tsconfig !== undefined) {
        // tsconfig.json allows comments and trailing commas; only a `files` list that parses is checked.
        const files = /"files"\s*:\s*\[([^\]]*)\]/.exec(tsconfig);
        for (const m of (files?.[1] ?? '').matchAll(/"([^"]+)"/g)) {
            const path = (m[1] ?? '').replace(/^\.\//, '');
            if (hidden(path)) problems.push(`tsconfig.json lists the hidden file "${path}" in "files"`);
        }
    }
    if (kind === 'typescript-web') {
        // The IDE serves the page with the project's own Vite, which reads its vite.config: one may move the page
        // (`root`), so the page is only looked for at the root when there is none. p5 itself is the starter's choice.
        const config = VITE_CONFIGS.some(name => read(name) !== undefined);
        if (!config && read('index.html') === undefined) problems.push('index.html is missing at the repository root: Vite serves the page from it');
        if (!dependenciesOf(manifest).has('vite')) problems.push('package.json does not depend on vite, which the IDE serves the page with');
    }
    return problems;
}

/** The names Vite finds its config by, at the project root. */
const VITE_CONFIGS = ['vite.config.ts', 'vite.config.mts', 'vite.config.cts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cjs'];

/** Every string in a parsed JSON value, keys excluded. */
function stringsOf(value: unknown): string[] {
    if (typeof value === 'string') return [value];
    if (Array.isArray(value)) return value.flatMap(stringsOf);
    if (typeof value === 'object' && value !== null) return Object.values(value).flatMap(stringsOf);
    return [];
}

/** The package names a parsed `package.json` depends on, in `dependencies` or `devDependencies`. */
function dependenciesOf(manifest: unknown): Set<string> {
    const names = new Set<string>();
    if (typeof manifest !== 'object' || manifest === null) return names;
    for (const field of ['dependencies', 'devDependencies'] as const) {
        const deps: unknown = field in manifest ? Reflect.get(manifest, field) : undefined;
        if (typeof deps === 'object' && deps !== null) for (const name of Object.keys(deps)) names.add(name);
    }
    return names;
}
