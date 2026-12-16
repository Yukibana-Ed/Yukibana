/**
 * SPDX-License-Identifier: MIT
 */
import { fullTeacherSchema, type TeacherConfig } from '@yukibana/config/common';
import { expectation, fieldOf } from '@yukibana/config/issues';
import * as jsoncParser from 'jsonc-parser';
import { JSONSchema } from 'zod/v4/core';
import { Path } from '../controls/common';
import { FieldDescriptor } from './fields';

/** Something wrong with the file. Errors make the build fail; warnings don't. */
export interface ConfigProblem {
    severity: 'error' | 'warning';
    /** The setting it is about, as a path into the file; [] for the whole file */
    path: Path;
    /** What is wrong, without the setting's name: "must be true or false" */
    message: string;
    /** The message is a whole sentence of its own (from the build), not to be prefixed with the setting's name */
    standalone?: boolean;
    /** For JSON syntax errors: where in the text */
    offset?: number;
    length?: number;
}

/** What the editor knows from the text alone */
export interface TextCheck {
    /** The file's values as written, `{}` when it isn't an object */
    values: Record<string, unknown>;
    /** The parsed config, when the file passes the schema: what the disk checks run on */
    config: TeacherConfig | undefined;
    problems: ConfigProblem[];
}

/**
 * Checks `text` the way the CLI and the build do: JSON syntax, then the teacher schema
 * (`fullTeacherSchema`, the parser the CLI uses), plus a warning for every setting the
 * schema doesn't know.
 */
export function checkText(text: string, jsonSchema: JSONSchema.JSONSchema): TextCheck {
    const problems: ConfigProblem[] = [];

    const syntaxErrors: jsoncParser.ParseError[] = [];
    const parsed: unknown = jsoncParser.parse(text, syntaxErrors, { allowTrailingComma: false, disallowComments: true });
    for (const err of syntaxErrors) {
        problems.push({
            severity: 'error',
            path: [],
            message: `invalid JSON: ${syntaxMessage(err.error)}`,
            offset: err.offset,
            length: err.length,
        });
    }
    const values = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};

    const result = fullTeacherSchema.safeParse(parsed);
    if (!result.success) {
        for (const issue of result.error.issues) {
            problems.push({ severity: 'error', path: issue.path as Path, message: expectation(issue) });
        }
    }

    problems.push(...unknownSettings(values, jsonSchema, []));

    return { values, config: result.success && syntaxErrors.length === 0 ? result.data : undefined, problems };
}

/** Warnings for keys the schema doesn't list, at every level of the schema's objects */
function unknownSettings(value: unknown, schema: JSONSchema.JSONSchema, path: Path): ConfigProblem[] {
    const properties = schema.properties as Record<string, JSONSchema.JSONSchema> | undefined;
    if (properties === undefined || value === null || typeof value !== 'object' || Array.isArray(value)) {
        return [];
    }
    // an object with `additionalProperties` (like `layout.views`) takes any key
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) {
        return [];
    }
    return Object.entries(value).flatMap(([key, v]) =>
        key in properties
            ? unknownSettings(v, properties[key], [...path, key])
            : [{ severity: 'warning' as const, path: [...path, key], message: 'is not a setting Yukibana knows; it stays in the file but does nothing' }],
    );
}

function syntaxMessage(code: jsoncParser.ParseErrorCode): string {
    // "PropertyNameExpected" → "property name expected"
    return jsoncParser
        .printParseErrorCode(code)
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase();
}

/** The problem as one sentence naming its setting, as the CLI says it: `"features.ai" must be true or false` */
export function problemSentence(problem: ConfigProblem): string {
    const field = fieldOf(problem.path);
    if (problem.standalone) {
        // a sentence of its own, which may start with a file name (build.sbt): kept as written
        return problem.message;
    }
    return field === '' ? capitalize(problem.message) : `"${field}" ${problem.message}`;
}

export function capitalize(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Sorts problems by the form row they belong to: the field whose path is the longest
 * prefix of the problem's path. Problems with no row (whole file, hidden or unknown
 * settings) come back under `unplaced`.
 */
export function groupByField(problems: readonly ConfigProblem[], fields: readonly FieldDescriptor[]): { byField: Map<string, ConfigProblem[]>; unplaced: ConfigProblem[] } {
    const byField = new Map<string, ConfigProblem[]>();
    const unplaced: ConfigProblem[] = [];
    for (const problem of problems) {
        const field = fieldFor(problem.path, fields);
        if (field === undefined) {
            unplaced.push(problem);
        } else {
            byField.set(field.key, [...(byField.get(field.key) ?? []), problem]);
        }
    }
    return { byField, unplaced };
}

export function fieldFor(path: Path, fields: readonly FieldDescriptor[]): FieldDescriptor | undefined {
    let best: FieldDescriptor | undefined;
    for (const field of fields) {
        const isPrefix = field.path.length <= path.length && field.path.every((k, i) => String(k) === String(path[i]));
        if (isPrefix && (best === undefined || field.path.length > best.path.length)) {
            best = field;
        }
    }
    return best;
}

/** Text range of the setting at `path`: its value, or the nearest enclosing value that exists */
export function rangeOf(text: string, problem: ConfigProblem): { offset: number; length: number } {
    if (problem.offset !== undefined) {
        return { offset: problem.offset, length: problem.length ?? 0 };
    }
    const root = jsoncParser.parseTree(text);
    if (root === undefined) {
        return { offset: 0, length: 0 };
    }
    for (let n = problem.path.length; n >= 0; n--) {
        const node = jsoncParser.findNodeAtLocation(root, problem.path.slice(0, n));
        if (node !== undefined) {
            // an unknown or wrong key: point at "key": value, not just the value
            const target = n === problem.path.length && node.parent?.type === 'property' ? node.parent : node;
            // the whole root object is too wide: point at its first character
            return n === 0 ? { offset: target.offset, length: 1 } : { offset: target.offset, length: target.length };
        }
    }
    return { offset: 0, length: 0 };
}
