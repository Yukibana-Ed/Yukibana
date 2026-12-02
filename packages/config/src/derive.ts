/**
 * SPDX-License-Identifier: MIT
 */

import type { AssignmentSettings, Kind } from './assignment.js';
import type { StudentConfig, TeacherConfig } from './common.js';
import type { IDESettings } from './ide.js';
import { CONFIG_FILE } from './schema.js';
import type { TeacherSettings } from './teacher.js';

/** The IDE's own state. Everything the IDE is set up with is declared in
 *  this file and read by the Theia fork, so a `.theia` folder is only ever
 *  one person's leftovers: it is in no archive and no submission. */
export const IDE_STATE = '.theia';

/** What can never be in a starter: the history (which would contain the
 *  hidden tests' every version), the teacher's own CI, the IDE's state, and
 *  the config file itself, which is replaced by the copy `starterConfig`
 *  writes. */
export const ALWAYS_EXCLUDED: readonly string[] = ['.git', '.github', IDE_STATE, CONFIG_FILE];

/** What no submission carries, whatever the project says: a student's
 *  history is theirs and can be large, the IDE's state is not work, and
 *  what a package manager installed is not the student's either. */
export const NEVER_SUBMITTED: readonly string[] = ['.git', IDE_STATE, '**/node_modules'];

/** What each build system leaves lying around that no archive carries,
 *  starter, teacher or submission. A teacher builds from their working
 *  tree, not from git, so this is what keeps a local `target/` out of a
 *  release. Paths at the root only. */
const KIND_OUTPUT: Record<Kind, readonly string[]> = {
    'rust-cargo': ['target'],
    'scala-sbt': ['target', 'project/target', 'project/project', '.bsp', '.bloop', '.metals', '.scala-build', '.idea'],
};

/** Every pattern the starter drops for `config`, hidden paths last. */
export function excludes(config: AssignmentSettings & TeacherSettings): readonly string[] {
    return [...ALWAYS_EXCLUDED, ...(config.kind !== undefined ? KIND_OUTPUT[config.kind] : []), ...config.hidden];
}

/** What a teacher assembly takes from the teacher's version rather than the
 *  student's: this file, which decides the rest and so is never the
 *  student's to say, everything read-only and everything hidden. */
export function protectedPaths(config: IDESettings | (IDESettings & TeacherSettings)): readonly string[] {
    const hidden = 'hidden' in config ? config.hidden : [];
    return [CONFIG_FILE, ...config.readOnly, ...hidden];
}

export function starterConfig(config: TeacherConfig, releaseId?: string): StudentConfig {
    const { hidden: _, ...rest } = config;
    const starter: StudentConfig = { ...rest };
    if (releaseId !== undefined) {
        starter.releaseId = releaseId;
    }
    return starter;
}
