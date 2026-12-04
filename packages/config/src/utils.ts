import * as z from 'zod';
import type { TeacherConfig } from './common.js';
import { starterConfig } from './derive.js';
import { parseStudentSettings } from './parsing.js';

export const bool = z.boolean();
export const on = bool.default(true);
export const flags = z.record(z.string(), bool);
export const paths = z.array(z.string());

/** A list of globs relative to the project root. */
export const globs = paths.check(
    z.refine((list: string[]) => list.every(s => s !== ''), 'must be a list of paths'),
    z.refine((list: string[]) => !list.some(s => s.startsWith('/') || s.split('/').includes('..')), 'paths are relative to the project root'),
);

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
    return canonical(student.settings) === canonical(starterConfig(teacher, releaseId));
}
