/**
 * SPDX-License-Identifier: MIT
 */
import { nls } from '@theia/core';
import * as React from 'react';
import { useCommittedInput } from './common';

export interface StringListEditorProps {
    inputId: string;
    /** null: the setting is unset (only when `nullable`) */
    items: string[] | null;
    nullable?: boolean;
    placeholder?: string;
    onChange(items: string[] | null): void;
    /** Shown after each entry, e.g. a match count */
    renderExtra?(item: string, index: number): React.ReactNode;
    /** Extra buttons next to "Add", e.g. "Browse…" */
    renderActions?(): React.ReactNode;
}

/** Editable list of strings: one input per entry, a remove button, and an input to add one */
export const StringListEditor = (props: StringListEditorProps): React.ReactNode => {
    const items = props.items ?? [];
    const replace = (index: number, text: string): void => {
        const next = [...items];
        if (text.trim() === '') {
            next.splice(index, 1);
        } else {
            next[index] = text.trim();
        }
        props.onChange(next);
    };
    const remove = (index: number): void => props.onChange(items.filter((_, i) => i !== index));

    return (
        <div className='config-string-list'>
            {props.items === null && <div className='config-control-note'>{nls.localize('yukibana/authoring/configEditor/notSet', 'Not set')}</div>}
            {items.map((item, index) => (
                <div className='config-string-list-row' key={index}>
                    <StringListEntry value={item} onCommit={text => replace(index, text)} />
                    <button type='button' className='theia-button secondary config-icon-button' title={nls.localizeByDefault('Remove')} onClick={() => remove(index)}>
                        <span className='codicon codicon-close' />
                    </button>
                    {props.renderExtra?.(item, index)}
                </div>
            ))}
            <StringListAdd inputId={props.inputId} placeholder={props.placeholder} onAdd={text => props.onChange([...items, text])} actions={props.renderActions?.()} />
            {props.nullable && props.items !== null && (
                // oxlint-disable-next-line unicorn/no-null
                <button type='button' className='theia-button secondary' onClick={() => props.onChange(null)}>
                    {nls.localize('yukibana/authoring/configEditor/unset', 'Unset')}
                </button>
            )}
        </div>
    );
};

const StringListEntry = ({ value, onCommit }: { value: string; onCommit(text: string): void }): React.ReactNode => {
    const input = useCommittedInput(value, onCommit);
    return <input type='text' className='theia-input' {...input} />;
};

const StringListAdd = (props: { inputId: string; placeholder?: string; actions?: React.ReactNode; onAdd(text: string): void }): React.ReactNode => {
    const [text, setText] = React.useState('');
    const add = (): void => {
        if (text.trim() !== '') {
            props.onAdd(text.trim());
            setText('');
        }
    };
    return (
        <div className='config-string-list-add'>
            <input
                id={props.inputId}
                type='text'
                className='theia-input'
                placeholder={props.placeholder}
                value={text}
                onChange={e => setText(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && add()}
            />
            <button type='button' className='theia-button secondary' disabled={text.trim() === ''} onClick={add}>
                {nls.localizeByDefault('Add')}
            </button>
            {props.actions}
        </div>
    );
};
