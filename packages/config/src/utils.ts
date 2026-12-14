import { projectIdSchema } from './assignment.js';
import type { StudentConfig, TeacherConfig } from './common.js';
import { starterConfig } from './derive.js';
import { parseStudentSettings } from './parsing.js';

const IGNORED_PROPERTIES = ['releaseId', '$schema'] as const satisfies readonly (keyof StudentConfig)[];

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** JSON with object keys sorted, so two files that say the same thing in a
 *  different order compare equal. */

export function canonical(v: unknown): string {
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    if (isObject(v))
        return `{${Object.keys(v)
            .toSorted()
            .map(k => `${JSON.stringify(k)}:${canonical(v[k])}`)
            .join(',')}}`;
    return JSON.stringify(v);
}

function withoutIgnoredProperties(config: StudentConfig): Omit<StudentConfig, (typeof IGNORED_PROPERTIES)[number]> {
    const result = { ...config };
    for (const prop of IGNORED_PROPERTIES) {
        delete result[prop];
    }
    return result;
}

/** Whether a student's copy of the file says what the starter's copy said,
 *  `projectId`, `releaseId` and formatting aside. The release id differs
 *  from one release to the next by design, so it is not a change the
 *  student made; whether it names the right release is the download's
 *  question, not this one. An assembly asks this to tell a
 *  student who changed their read-only list from one who did not; the copy
 *  is replaced by the teacher's either way. */
export function sameStudentConfig(teacher: TeacherConfig, studentText: string, releaseId?: string): boolean {
    let student = parseStudentSettings(studentText);
    if (!student.ok) {
        return false;
    }
    const actualConfig = withoutIgnoredProperties(student.settings);
    const expectedConfig = withoutIgnoredProperties(starterConfig(teacher, releaseId));

    return canonical(actualConfig) === canonical(expectedConfig);
}

/** `true` iff `s` could be a project id. `build --project` checks it, so a
 *  starter never carries an id its own `yukibana.json` would refuse. */
export function isProjectId(s: string): boolean {
    return projectIdSchema.safeParse(s).success;
}
