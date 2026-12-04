/** What bringing a student's folder up to a newer release does to each file.
 *
 *  A student's folder started from one release's starter (its `yukibana.json`
 *  says which: the stamp). The teacher has since published another. The
 *  IDE's update, and any other host, asks `planUpdate` what to do with every
 *  path, and gets one of four answers:
 *
 *  * `write` / `delete`: decided. Either the path is protected (read-only in
 *    either release, or `yukibana.json`), and protected files are the
 *    teacher's, or only the teacher changed it, so taking their version
 *    loses nothing the student wrote.
 *  * `merge`: an editable text file that both changed. The host keeps the
 *    student's version and offers a three-way merge (base, theirs, the
 *    student's file); this library does not merge.
 *  * `choose`: both did something no line merge can join (a binary file, a
 *    file one of them deleted, two different files created at one path).
 *    The host keeps the student's state and offers the teacher's.
 *
 *  "Protected in either release" is the rule, rather than "in the newest",
 *  because the stamp moves with the update: before it, grading measures the
 *  folder against the old release, after it against the new one, and a path
 *  protected in either is one where the student's copy would read as
 *  tampering on one side of that move. Matching uses `matcher`, the same as
 *  the assembly, so the update and grading agree on what is protected; the
 *  patterns come from the two starters' configs, never from the folder's
 *  copy, which the student can edit. A starter's config has no `hidden`
 *  (`starterConfig` drops it), so a file the teacher moved into `hidden`
 *  looks deleted here: a protected or untouched one is deleted, which is
 *  right, and one the student changed is a `choose`, where keeping it may
 *  be reported at grading. That is a limit of what a student may know.
 *
 *  "Same" means the same bytes and the same executable bit, so a script the
 *  teacher made executable is updated. Only regular files are compared.
 *  Something that is not a regular file in the folder where a starter has
 *  one (a symlink, a directory) is never the same as anything.
 *
 *  Pure: two starters' entries and a snapshot of the folder in, decisions
 *  out. `wantedPaths` says which folder paths the snapshot must hold.
 */

import { CONFIG_FILE, parseStudentSettings, type StudentConfig } from '@yukibana/config';
import { submissionRoot } from './assemble.js';
import { matcher } from './glob.js';
import type { Entry } from './tar.js';

/** One version of a file. `mode` holds the permission bits, as in `Entry`. */
export interface Version {
    /** The file's contents. */
    readonly data: Uint8Array;
    /** The file's Unix permission bits. */
    readonly mode: number;
}

/** What the folder holds at a path: a regular file, or `other` for a
 *  symlink, a directory or anything else where a file could be. A path
 *  that is not in the map is absent. */
export type FolderEntry =
    | ({
          /** What is at the path: a regular file. */
          readonly kind: 'file';
      } & Version)
    | {
          /** What is at the path: a symlink, a directory or anything else. */
          readonly kind: 'other';
      };

/** The folder's paths the plan needs (see `wantedPaths`), relative to the
 *  folder's root with forward slashes. */
export type Folder = ReadonlyMap<string, FolderEntry>;

/** Why a `choose` cannot be a line merge. */
export type ChooseReason =
    /** Both changed it, and one of the versions is not text (or not a file). */
    | 'binary'
    /** Both created a file at a path the base did not have, differently. */
    | 'bothAdded'
    /** The student deleted it; the teacher changed it. */
    | 'deletedByStudent'
    /** The teacher deleted it (or made it hidden); the student changed it. */
    | 'deletedByTeacher';

/** One path's fate: `write` the newest release's version, `delete` the
 *  folder's file, offer a three-way `merge`, or ask the person to `choose`.
 *  A host applies `write` and `delete` without asking the person what the
 *  result should be (where `editedByStudent` is set, it warns first and
 *  keeps the old copy); it applies nothing for `merge` and `choose` until
 *  the person has settled them.
 *
 *  Invariant: `editedByStudent` and `newlyProtected` are only ever true
 *  where `protected` is; an unprotected path the student changed is a
 *  `merge` or a `choose`, never a `write` or `delete`. */
export type Change =
    | {
          /** What a host does: write `theirs` at `path`, replacing whatever is there. */
          readonly kind: 'write';
          /** The path, relative to the folder's root with forward slashes. */
          readonly path: string;
          /** The newest release's version, to write. */
          readonly theirs: Version;
          /** `true` iff the path is read-only in either release, or is `yukibana.json`. */
          readonly protected: boolean;
          /** `true` iff the folder has something at the path that differs from
           *  the base release's file (or the base has none), so writing
           *  replaces something the student did: a host warns before, and
           *  keeps the old copy. */
          readonly editedByStudent: boolean;
          /** `true` iff the path is read-only in the newest release and
           *  editable in the base, and is not `yukibana.json`: what the student
           *  did there was their work until now. */
          readonly newlyProtected: boolean;
      }
    | {
          /** What a host does: delete what the folder has at `path`. */
          readonly kind: 'delete';
          /** The path, relative to the folder's root with forward slashes. */
          readonly path: string;
          /** `true` iff the path is read-only in either release, or is `yukibana.json`. */
          readonly protected: boolean;
          /** `true` iff what the folder has at the path differs from the base
           *  release's file (or the base has none), so deleting it loses something the student
           *  did: a host warns before, and keeps the old copy. */
          readonly editedByStudent: boolean;
          /** `true` iff the path is read-only in the newest release and
           *  editable in the base, and is not `yukibana.json`: what the student
           *  did there was their work until now. */
          readonly newlyProtected: boolean;
      }
    | {
          /** What a host does: keep the student's text file and offer a three-way merge. */
          readonly kind: 'merge';
          /** The path, relative to the folder's root with forward slashes. */
          readonly path: string;
          /** The base release's version, the merge's common ancestor. `planUpdate`
           *  makes a `merge` only where the base has a file, so it never gives
           *  null here; the type allows it for a host that builds its own. */
          readonly base: Version | null;
          /** The newest release's version. */
          readonly theirs: Version;
      }
    | {
          /** What a host does: keep the student's state and offer the newest release's. */
          readonly kind: 'choose';
          /** The path, relative to the folder's root with forward slashes. */
          readonly path: string;
          /** Why no line merge can join the two. */
          readonly reason: ChooseReason;
          /** The base release's version; null where the base has no file (`bothAdded`). */
          readonly base: Version | null;
          /** The newest release's version; null where it has no file (`deletedByTeacher`). */
          readonly theirs: Version | null;
      };

/** What updating a student's folder to the newest starter would change, path by path. */
export interface UpdatePlan {
    /** The release the folder is updated to, as the newest starter's config
     *  says; null for a starter built without one. */
    readonly to: string | null | undefined;
    /** The release the folder started from, as the base starter's config
     *  says; null for a starter built without one. */
    readonly from: string | null | undefined;
    /** The newest release's config. */
    readonly config: StudentConfig;
    /** One change per path that differs, in the order a host applies the
     *  decided ones: deletes, then writes, `yukibana.json` last, each group by
     *  path. Deletes go first so that a rename that only changes case does not
     *  delete the new file on a case-insensitive disk. `yukibana.json` goes
     *  last because it carries the stamp: a host that stops halfway leaves a
     *  folder that still says it is on the old release. `merge` and `choose`
     *  come after, by path. A path where nothing is to be done is not listed. */
    readonly changes: readonly Change[];
}

/** The outcome of `planUpdate`: a plan, or the one sentence that says why there is none. */
export type Planned =
    | {
          /** `true` iff there is a plan. */
          readonly ok: true;
          /** The plan. */
          readonly plan: UpdatePlan;
      }
    | {
          /** `true` iff there is a plan. */
          readonly ok: false;
          /** Why there is none, in a sentence. */
          readonly problem: string;
      };

/** Returns, sorted, the paths of `folderPaths` (every file in the folder,
 *  relative) whose contents `planUpdate` needs, together with every path
 *  either starter has. A folder file that neither starter has matters only when it is
 *  protected: an update deletes it, as the assembly would ignore or flag it. */
export function wantedPaths(base: readonly Entry[], newest: readonly Entry[], folderPaths: Iterable<string>): string[] {
    const configs = bothConfigs(base, newest);
    const wanted = new Set<string>([...filesOf(base).keys(), ...filesOf(newest).keys()]);
    if (configs.ok) {
        const isProtected = protectedIn(configs.base, configs.newest);
        for (const p of folderPaths) if (isProtected(p)) wanted.add(p);
    }
    return [...wanted].toSorted();
}

/** Returns a plan that classifies every path of either starter, and every
 *  protected path of the folder; or, when either starter has no
 *  `yukibana.json` or one that does not parse, the sentence that says so.
 *  `base` and `newest` are the two releases' starters as read
 *  (`readArchive`), wrapped in a folder or not.
 *
 *  - Requires: `folder` holds at least the paths `wantedPaths` returns for
 *    the folder. Not checked, because the plan cannot tell a path left out
 *    from a file the student deleted: a wanted path left out reads as
 *    deleted, and a protected file left out stays in the folder. */
export function planUpdate(base: readonly Entry[], newest: readonly Entry[], folder: Folder): Planned {
    const configs = bothConfigs(base, newest);
    if (!configs.ok) return configs;
    const isProtected = protectedIn(configs.base, configs.newest);
    const wasProtected = protectedIn(configs.base);
    const before = filesOf(base);
    const after = filesOf(newest);
    const paths = new Set([...before.keys(), ...after.keys(), ...[...folder.keys()].filter(isProtected)]);

    const changes: Change[] = [];
    for (const path of paths) {
        const change = decide(path, before.get(path) ?? null, after.get(path) ?? null, folder.get(path) ?? null, isProtected(path), wasProtected(path));
        if (change !== null) changes.push(change);
    }
    changes.sort((a, b) => rank(a) - rank(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { ok: true, plan: { from: configs.base.releaseId, to: configs.newest.releaseId, config: configs.newest, changes } };
}

/** `true` iff the plan changes nothing but `yukibana.json`, which the student
 *  never edits: the newest release differs from the base only in what the
 *  student does not receive (hidden tests, the teacher archive) or in the
 *  config itself. A host can then move the stamp without asking. */
export function onlyTheStamp(plan: UpdatePlan): boolean {
    return plan.changes.every(c => c.path === CONFIG_FILE && c.kind === 'write' && !c.editedByStudent);
}

function decide(path: string, b: Version | null, t: Version | null, m: FolderEntry | null, isProtected: boolean, wasProtected: boolean): Change | null {
    if (m !== null && t !== null && same(m, t)) return null;
    if (m === null && t === null) return null;

    const studentChanged = m === null ? b !== null : b === null || !same(m, b);
    if (!isProtected) {
        if (sameVersion(b, t)) return null;
        if (studentChanged) return toSettle(path, b, t, m);
    }
    // Protected, or only the teacher changed it: the teacher's version
    const flags = { protected: isProtected, editedByStudent: isProtected && m !== null && studentChanged, newlyProtected: isProtected && !wasProtected && path !== CONFIG_FILE };
    return t === null ? { kind: 'delete', path, ...flags } : { kind: 'write', path, theirs: t, ...flags };
}

/** A path both changed, which the student settles: merged when it can be, else chosen. */
function toSettle(path: string, b: Version | null, t: Version | null, m: FolderEntry | null): Change {
    if (m === null) return { kind: 'choose', path, reason: 'deletedByStudent', base: b, theirs: t };
    if (t === null) return { kind: 'choose', path, reason: 'deletedByTeacher', base: b, theirs: t };
    if (b === null) return { kind: 'choose', path, reason: 'bothAdded', base: b, theirs: t };
    if (m.kind !== 'file' || !isText(m.data) || !isText(b.data) || !isText(t.data)) return { kind: 'choose', path, reason: 'binary', base: b, theirs: t };
    return { kind: 'merge', path, base: b, theirs: t };
}

function rank(c: Change): number {
    if (c.kind === 'delete') return 0;
    if (c.kind === 'write') return c.path === CONFIG_FILE ? 2 : 1;
    return 3;
}

/** The regular files of a starter, by path relative to its root (a
 *  starter `git archive` made is wrapped in one folder). */
function filesOf(entries: readonly Entry[]): Map<string, Version> {
    const files = new Map<string, Version>();
    for (const e of submissionRoot(entries)) if (e.type === 'file') files.set(e.path, { data: e.data, mode: e.mode });
    return files;
}

type Configs = { ok: true; base: StudentConfig; newest: StudentConfig } | { ok: false; problem: string };

function bothConfigs(base: readonly Entry[], newest: readonly Entry[]): Configs {
    const b = configOf(base, 'the release this folder started from');
    if (!b.ok) return b;
    const n = configOf(newest, 'the newest release');
    if (!n.ok) return n;
    return { ok: true, base: b.config, newest: n.config };
}

function configOf(entries: readonly Entry[], which: string): { ok: true; config: StudentConfig } | { ok: false; problem: string } {
    const file = filesOf(entries).get(CONFIG_FILE);
    if (file === undefined) return { ok: false, problem: `${which} has no ${CONFIG_FILE}` };
    const parsed = parseStudentSettings(new TextDecoder().decode(file.data));
    return parsed.ok ? { ok: true, config: parsed.settings } : { ok: false, problem: `${which}: ${parsed.error}` };
}

function protectedIn(...configs: readonly StudentConfig[]): (path: string) => boolean {
    // Not protectedPaths: hidden paths are the teacher's to grade, but a student's own file there is not the update's to delete
    const matches = configs.map(c => matcher(c.readOnly));
    return path => path === CONFIG_FILE || matches.some(m => m(path));
}

function same(m: FolderEntry, v: Version): boolean {
    return m.kind === 'file' && sameVersion(m, v);
}

function sameVersion(a: Version | null, b: Version | null): boolean {
    if (a === null || b === null) return a === b;
    return (a.mode & 0o111) === (b.mode & 0o111) && a.data.length === b.data.length && a.data.every((x, i) => x === b.data[i]);
}

/** `true` iff a person would merge the bytes line by line: UTF-8, and no NUL,
 *  which is how git tells too. */
export function isText(bytes: Uint8Array): boolean {
    if (bytes.includes(0)) return false;
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return true;
    } catch {
        return false;
    }
}
