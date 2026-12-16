/**
 * SPDX-License-Identifier: MIT
 */
import { fullTeacherSchema } from '@yukibana/config/common';
import * as jsoncParser from 'jsonc-parser';
import { JSONSchema } from 'zod/v4/core';
import { BasicControlId, ControlId, Path, unwrapNullable } from '../controls/common';
import { HINTS, SectionId } from './layout';

export interface FieldDescriptor {
    path: Path;
    key: string;
    schema: JSONSchema.JSONSchema;
    label: string;
    description?: string;
    section: SectionId;
    order: number;
    control: ControlId | BasicControlId;
    props?: Record<string, unknown>;
}

function humanize(name: string): string {
    // Split on '_', '-' or capitalization boundary
    const words = name.split(/_|-|(?<=[a-z])(?=[A-Z])|(?<=[a-z][A-Z])(?=[A-Z][^A-Z])/).map(w => {
        // Keep all upper case word
        if (w.toLocaleUpperCase() === w) {
            return w;
        }
        return w[0].toLocaleUpperCase() + w.slice(1).toLocaleLowerCase();
    });
    return words.join(' ');
}

function basicControlFor(outer: JSONSchema.JSONSchema): BasicControlId {
    // `kind`, `projectId`, `submission.include` are `anyOf [T, null]`: pick the control for T
    const { schema } = unwrapNullable(outer);
    if (schema.enum) {
        return 'select';
    }
    switch (schema.type) {
        case 'boolean':
            return 'toggle';
        case 'string':
            return 'text';
        case 'number':
        case 'integer':
            return 'number';
        case 'array':
            return 'array';
        case 'object':
            return 'object';
        default:
            return 'json';
    }
}

function collectFields(schema: JSONSchema.JSONSchema, path: Path): FieldDescriptor[] {
    const key = path.join('.');
    const hint = HINTS[key];
    if (hint?.hidden) {
        return [];
    }
    // an object without its own control is a container: go into it
    if (schema.type === 'object' && !hint?.control && schema.properties) {
        return Object.entries(schema.properties).flatMap(([k, s]) => collectFields(s as JSONSchema.JSONSchema, [...path, k]));
    }
    return [
        {
            path,
            key,
            schema,
            label: hint?.label ?? humanize(String(path[path.length - 1])),
            description: schema.description,
            section: hint?.section ?? 'more',
            order: hint?.order ?? Number.MAX_SAFE_INTEGER,
            control: hint?.control ?? basicControlFor(schema),
            props: hint?.props,
        },
    ];
}

export function buildFields(schema: JSONSchema.JSONSchema): FieldDescriptor[] {
    const fields = collectFields(schema, []);
    fields.sort((a, b) => a.order - b.order);
    return fields;
}

export function collectErrors(text: string): Map<string, string[]> {
    const errors = new Map<string, string[]>();
    const jsonErrors: jsoncParser.ParseError[] = [];
    const data = jsoncParser.parse(text, jsonErrors) ?? {};
    if (jsonErrors.length !== 0) {
        const topLevel = [];
        for (const err of jsonErrors) {
            const errorName = jsoncParser.printParseErrorCode(err.error);
            topLevel.push(`JSON error at offset ${err.offset} (len: ${err.length}): ${errorName}`);
        }
        errors.set('', topLevel);
    }
    const res = fullTeacherSchema.safeParse(data);
    if (!res.success) {
        res.error.issues.forEach(issue => {
            const path = issue.path.join('.');
            if (!errors.has(path)) {
                errors.set(path, []);
            }
            errors.get(path)!.push(issue.message);
        });
    }
    return errors;
}

export function getAt(values: unknown, path: Path): unknown {
    return path.reduce<unknown>((v, k) => (v !== null && typeof v === 'object' ? (v as Record<string | number, unknown>)[k] : undefined), values);
}
