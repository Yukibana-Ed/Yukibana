/**
 * SPDX-License-Identifier: MIT
 */

import type { AssignmentSettings, Kind } from './assignment.js';
import type { StudentConfig, TeacherConfig } from './common.js';
import type { IDESettings } from './ide.js';
import { CONFIG_FILE, SRC_CONFIG_FILE, STUDENT_SCHEMA_URL } from './schema.js';
import type { TeacherSettings } from './teacher.js';

/** The IDE's own state. Everything the IDE is set up with is declared in
 *  this file and read by the Theia fork, so a `.theia` folder is only ever
 *  one person's leftovers: it is in no archive and no submission. */
export const IDE_STATE = '.theia';

/** What can never be in a starter: the history (which would contain the
 *  hidden tests' every version), the teacher's own CI, the IDE's state, and
 *  the config file itself, which is replaced by the copy `starterConfig`
 *  writes. */
export const ALWAYS_EXCLUDED: readonly string[] = ['.git', '.github', IDE_STATE, CONFIG_FILE, SRC_CONFIG_FILE];

/** What no submission carries, whatever the project says: a student's
 *  history is theirs and can be large, the IDE's state is not work, and
 *  what a package manager installed is not the student's either. */
export const NEVER_SUBMITTED: readonly string[] = ['.git', IDE_STATE, '**/node_modules'];

/** What each build system leaves lying around that no archive carries,
 *  starter, teacher or submission. A teacher builds from their working
 *  tree, not from git, so this is what keeps a local `target/` out of a
 *  release. Paths at the root only.
 *
 *  An npm project's `node_modules` is here as well as in `NEVER_SUBMITTED`:
 *  that list only keeps it out of a submission, and a teacher's installed
 *  packages (hundreds of megabytes, some built for their machine alone) must
 *  not reach a starter either. The IDE installs them from the lockfile. */
const NPM_OUTPUT: readonly string[] = ['node_modules', 'dist', 'coverage', '*.tsbuildinfo'];
const KIND_OUTPUT: Record<Kind, readonly string[]> = {
    'rust-cargo': ['target'],
    'scala-sbt': ['target', 'project/target', 'project/project', '.bsp', '.bloop', '.metals', '.scala-build', '.idea'],
    'typescript-node': NPM_OUTPUT,
    'typescript-web': NPM_OUTPUT,
};

/** Returns the root paths the build of a `kind` project leaves, which no archive carries. */
export function buildOutput(kind: Kind | null | undefined): readonly string[] {
    if (!kind) {
        return [];
    }
    return KIND_OUTPUT[kind];
}

/** Every pattern the starter drops for `config`, hidden paths last. */
export function excludes(config: AssignmentSettings & TeacherSettings): readonly string[] {
    return [...ALWAYS_EXCLUDED, ...buildOutput(config.kind), ...config.hidden];
}

/** What a teacher assembly takes from the teacher's version rather than the
 *  student's: this file, which decides the rest and so is never the
 *  student's to say, everything read-only and everything hidden. */
export function protectedPaths(config: IDESettings & TeacherSettings): readonly string[] {
    return [CONFIG_FILE, SRC_CONFIG_FILE, ...config.readOnly, ...config.hidden];
}

export function starterConfig(config: TeacherConfig, releaseId?: string, projectId?: string): StudentConfig {
    const { hidden: _, ...rest } = config;
    const starter: StudentConfig = { ...rest };
    if (releaseId !== undefined) {
        starter.releaseId = releaseId;
    }
    if (projectId !== undefined) {
        starter.projectId = projectId;
    }
    starter.$schema = STUDENT_SCHEMA_URL;
    return starter;
}
