/**
 * SPDX-License-Identifier: MIT
 */
import { nls } from '@theia/core';
import * as React from 'react';
import { ControlProps, effectiveValue, unwrapNullable, useCommittedInput } from './common';
import { StringListEditor } from './string-list';
import { FlagsEditor } from './view-toggles';

/** A schema `const`, or a field hinted `readOnly` (e.g. `projectId`, written by the build), can't be changed from the form */
const isFixed = (props: ControlProps): boolean => props.props?.readOnly === true || unwrapNullable(props.schema).schema.const !== undefined;

export const TextControl = (props: ControlProps): React.ReactNode => {
    const { nullable } = unwrapNullable(props.schema);
    const value = effectiveValue(props);
    // oxlint-disable-next-line unicorn/no-null
    const input = useCommittedInput(typeof value === 'string' ? value : '', text => props.onChange(nullable && text === '' ? null : text));
    return <input id={props.inputId} type='text' className='theia-input' readOnly={isFixed(props)} {...input} />;
};

export const NumberControl = (props: ControlProps): React.ReactNode => {
    const { schema, nullable } = unwrapNullable(props.schema);
    const value = effectiveValue(props);
    const input = useCommittedInput(typeof value === 'number' ? String(value) : '', text => {
        if (text.trim() === '') {
            // empty: null if allowed, otherwise leave the setting out so the default applies
            // oxlint-disable-next-line unicorn/no-null
            props.onChange(nullable ? null : undefined);
            return;
        }
        const n = Number(text);
        if (!Number.isFinite(n)) {
            return false;
        }
        // not rounded for integers: a fraction shows as a schema error instead of being changed silently
        props.onChange(n);
    });
    return (
        <input
            id={props.inputId}
            type='number'
            className='theia-input'
            readOnly={isFixed(props)}
            step={schema.type === 'integer' ? 1 : 'any'}
            min={typeof schema.minimum === 'number' ? schema.minimum : undefined}
            max={typeof schema.maximum === 'number' && schema.maximum < Number.MAX_SAFE_INTEGER ? schema.maximum : undefined}
            {...input}
        />
    );
};

export const ToggleControl = (props: ControlProps): React.ReactNode => (
    <input id={props.inputId} type='checkbox' className='theia-input' checked={effectiveValue(props) === true} onChange={e => props.onChange(e.target.checked)} />
);

const NONE = '';

export const SelectControl = (props: ControlProps): React.ReactNode => {
    const { schema, nullable } = unwrapNullable(props.schema);
    // a hint can list the options when the schema only says "string" (e.g. `submission.target`)
    const hinted = props.props?.options;
    const options = (Array.isArray(hinted) ? (hinted as unknown[]) : (schema.enum ?? [])).map(String);
    const value = effectiveValue(props);
    const current = value === null || value === undefined ? NONE : String(value);
    // a value the schema doesn't know still shows, so the form never hides what the file holds
    const unknown = current !== NONE && !options.includes(current);
    return (
        <select
            id={props.inputId}
            className='theia-select'
            value={current}
            // oxlint-disable-next-line unicorn/no-null
            onChange={e => props.onChange(e.target.value === NONE ? (nullable ? null : undefined) : e.target.value)}
        >
            {(nullable || current === NONE) && <option value={NONE}>{nls.localize('yukibana/authoring/configEditor/none', '(none)')}</option>}
            {unknown && <option value={current}>{current}</option>}
            {options.map(opt => (
                <option key={opt} value={opt}>
                    {opt}
                </option>
            ))}
        </select>
    );
};

/** Lists of strings; any other item type falls back to raw JSON */
export const ArrayControl = (props: ControlProps): React.ReactNode => {
    const { schema, nullable } = unwrapNullable(props.schema);
    const items = schema.items as { type?: unknown } | undefined;
    if (items?.type !== 'string') {
        return <JSONControl {...props} />;
    }
    const value = effectiveValue(props);
    // oxlint-disable-next-line unicorn/no-null
    return <StringListEditor inputId={props.inputId} items={Array.isArray(value) ? (value as string[]) : nullable ? null : []} nullable={nullable} onChange={props.onChange} />;
};

/** Records of booleans (`flags`) get on/off rows; any other object falls back to raw JSON */
export const ObjectControl = (props: ControlProps): React.ReactNode => {
    const { schema } = unwrapNullable(props.schema);
    const additional = schema.additionalProperties as { type?: unknown } | undefined;
    if (additional?.type !== 'boolean') {
        return <JSONControl {...props} />;
    }
    const value = effectiveValue(props);
    return <FlagsEditor inputId={props.inputId} flags={value !== null && typeof value === 'object' ? (value as Record<string, boolean>) : {}} onChange={props.onChange} />;
};

/** Raw JSON for anything the form has no control for; written only when it parses */
export const JSONControl = (props: ControlProps): React.ReactNode => {
    const value = effectiveValue(props);
    const text = value === undefined ? '' : JSON.stringify(value, undefined, 2);
    const [error, setError] = React.useState<string | undefined>(undefined);
    const input = useCommittedInput(text, draft => {
        if (draft.trim() === '') {
            setError(undefined);
            props.onChange(undefined);
            return;
        }
        try {
            props.onChange(JSON.parse(draft));
            setError(undefined);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
            // keep the draft so the user can fix it
            return true;
        }
    });
    return (
        <div className='config-json'>
            <textarea id={props.inputId} className='theia-input' rows={Math.min(10, Math.max(2, input.value.split('\n').length))} {...input} />
            {error && <div className='config-field-error'>{error}</div>}
        </div>
    );
};
