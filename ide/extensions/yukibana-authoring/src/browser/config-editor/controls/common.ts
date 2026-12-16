/**
 * SPDX-License-Identifier: MIT
 */
import * as React from 'react';
import { JSONSchema } from 'zod/v4/core';

export type Path = (string | number)[];

export interface ControlProps {
    schema: JSONSchema.JSONSchema;
    path: Path;
    /** Id for the control's main input, so the row's label points at it */
    inputId: string;
    value: unknown;
    onChange(value: unknown): void;
    services: ControlServices;
    props?: Record<string, unknown>;
}

export interface ControlServices {
    /** Workspace-relative paths of the files matching the glob */
    matchGlob(pattern: string): Promise<string[]>;
    /** Workspace-relative path of the chosen file, undefined if cancelled or outside the workspace */
    pickFile(): Promise<string | undefined>;
    viewIds(kind: 'views' | 'containers'): { id: string; label: string }[];
    /** Called when files in the workspace were added, deleted or changed */
    onFilesChanged(listener: () => void): { dispose(): void };
}

export type BasicControlId = 'select' | 'toggle' | 'text' | 'number' | 'array' | 'object' | 'json';
export type ControlId = BasicControlId | 'globList' | 'fileList' | 'filePicker' | 'viewToggles' | 'bytesAsMiB';

/**
 * zod writes `.nullable()` as `anyOf: [<schema>, { type: 'null' }]`.
 * Returns the inner schema and whether null is allowed.
 */
export function unwrapNullable(schema: JSONSchema.JSONSchema): { schema: JSONSchema.JSONSchema; nullable: boolean } {
    const variants = schema.anyOf as JSONSchema.JSONSchema[] | undefined;
    if (variants?.length === 2) {
        const inner = variants.find(s => s.type !== 'null');
        if (inner && variants.some(s => s.type === 'null')) {
            return {
                schema: { ...inner, description: schema.description ?? inner.description, default: schema.default ?? inner.default },
                nullable: true,
            };
        }
    }
    return { schema, nullable: false };
}

/** The value the file holds, or the schema default when the file leaves it out */
export function effectiveValue(props: ControlProps): unknown {
    return props.value === undefined ? props.schema.default : props.value;
}

/**
 * Keeps what the user types in local state and hands it to `commit` on blur or Enter.
 * Escape, or a `commit` that returns false, puts the file's value back.
 * The draft follows the file whenever the file changes (text view edits, undo).
 */
export function useCommittedInput(value: string, commit: (text: string) => boolean | void) {
    const [draft, setDraft] = React.useState(value);
    React.useEffect(() => setDraft(value), [value]);
    const doCommit = (): void => {
        if (draft !== value && commit(draft) === false) {
            setDraft(value);
        }
    };
    return {
        value: draft,
        onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
        onBlur: doCommit,
        onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement)) {
                doCommit();
            } else if (e.key === 'Escape') {
                setDraft(value);
            }
        },
    };
}
