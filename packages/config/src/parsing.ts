/**
 * SPDX-License-Identifier: MIT
 */

import * as z from 'zod';
import { fullStudentSchema, fullTeacherSchema, SCHEMA_VERSION, type StudentConfig, type TeacherConfig } from './common.js';
import { examSettingsSchema, type ExamSettings } from './exam.js';
import { expectation, fieldOf } from './issues.js';
import { isObject } from './utils.js';

/** Returns `text` as a JSON object, or why it is not one. */
function objectOf(text: string): { ok: true; raw: Record<string, unknown> } | { ok: false; error: string } {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch (e) {
        return {
            ok: false,
            error: `invalid JSON: ${e instanceof Error ? e.message : String(e)}`,
        };
    }
    return isObject(raw)
        ? { ok: true, raw }
        : {
              ok: false,
              error: `not a JSON object`,
          };
}

/** Returns every one of `issues` as a sentence naming its field, joined
 *  by "; ", because the teacher reads them and fixes the file. */
function sentence(issues: readonly z.core.$ZodIssue[]): string {
    if (issues.length === 0) return `invalid configuration`;
    return issues
        .map(issue => {
            const field = fieldOf(issue.path);
            return field === '' ? expectation(issue) : `"${field}" ${expectation(issue)}`;
        })
        .join('; ');
}

export function parse<T extends z.ZodType>(text: string, schema: T): { ok: true; settings: z.infer<T> } | { ok: false; error: string } {
    const read = objectOf(text);
    if (!read.ok) return read;
    const parsed = schema.safeParse(read.raw);
    return parsed.success ? { ok: true, settings: parsed.data } : { ok: false, error: sentence(parsed.error.issues) };
}

export function parseStudentSettings(text: string): { ok: true; settings: StudentConfig } | { ok: false; error: string } {
    return parse(text, fullStudentSchema);
}

export function parseTeacherSettings(text: string): { ok: true; settings: TeacherConfig } | { ok: false; error: string } {
    return parse(text, fullTeacherSchema);
}

export function parseExamSettings(text: string): { ok: true; settings: ExamSettings } | { ok: false; error: string } {
    return parse(text, examSettingsSchema);
}

export const DEFAULT_STUDENT_SETTINGS: StudentConfig = fullStudentSchema.parse({ version: SCHEMA_VERSION });
export const DEFAULT_TEACHER_SETTINGS: TeacherConfig = fullTeacherSchema.parse({ version: SCHEMA_VERSION });
