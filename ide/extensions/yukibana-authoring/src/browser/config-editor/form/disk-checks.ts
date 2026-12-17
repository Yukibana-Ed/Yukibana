/**
 * SPDX-License-Identifier: MIT
 */
import { matcher } from '@yukibana/client/lib/glob';
import { manifestProblems } from '@yukibana/client/starter';
import type { TeacherConfig } from '@yukibana/config/common';
import { excludes } from '@yukibana/config/derive';
import { ConfigProblem } from './problems';

/** The files the build manifests are read from, by `manifestProblems` */
export const MANIFEST_FILES = ['Cargo.toml', 'build.sbt'] as const;

/**
 * The checks that need the project's files, for a config that passed the schema.
 * Pure: `files` are the workspace's file paths, relative to its root, and `read`
 * returns a manifest's text (one of `MANIFEST_FILES`) or undefined if it is missing.
 *
 * Errors are the build's own checks (`planStarter`), so the editor fails where the build would:
 * - the manifest the `kind` needs is missing, or names a hidden path;
 * - `hidden` is not empty but matches nothing.
 * Warnings are things the build lets through but a teacher would want to know:
 * - a single `hidden` pattern matching nothing (when others do);
 * - `assignmentFile` or an `openFiles` entry that doesn't exist.
 */
export function diskProblems(config: TeacherConfig, files: readonly string[], read: (path: string) => string | undefined): ConfigProblem[] {
    const problems: ConfigProblem[] = [];

    for (const message of manifestProblems(config, read)) {
        // manifestProblems returns sentences only: the ones about hidden paths belong to `hidden`, the rest to `kind`
        problems.push({ severity: 'error', path: /hidden/.test(message) ? ['hidden'] : ['kind'], message, standalone: true });
    }

    // what the build drops anyway never counts as matched, as in planStarter
    const dropAlways = matcher(excludes({ ...config, hidden: [] }));
    const candidates = files.filter(f => !dropAlways(f));

    if (config.hidden.length > 0) {
        const unmatched = config.hidden.map((pattern, i) => ({ i, pattern, hits: candidates.some(matcher([pattern])) }));
        if (unmatched.every(p => !p.hits)) {
            problems.push({ severity: 'error', path: ['hidden'], message: 'matches nothing in the project, so the build fails; check the paths' });
        } else {
            for (const { i, pattern } of unmatched.filter(p => !p.hits)) {
                problems.push({ severity: 'warning', path: ['hidden', i], message: `"${pattern}" in "hidden" matches nothing in the project`, standalone: true });
            }
        }
    }

    const exists = new Set(files.map(normalize));
    if (!exists.has(normalize(config.assignmentFile))) {
        problems.push({ severity: 'warning', path: ['assignmentFile'], message: `names ${config.assignmentFile}, which doesn't exist` });
    }
    config.openFiles.forEach((file, i) => {
        if (!exists.has(normalize(file))) {
            problems.push({ severity: 'warning', path: ['openFiles', i], message: `"${file}" in "openFiles" doesn't exist`, standalone: true });
        }
    });

    return problems;
}

function normalize(path: string): string {
    return path.replace(/^\.?\//, '').replace(/\/+$/, '');
}
