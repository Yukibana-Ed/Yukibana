/**
 * SPDX-License-Identifier: MIT
 */
import { nls } from '@theia/core';
import * as React from 'react';
import { ControlProps, effectiveValue } from './common';

export interface FlagsEditorProps {
    inputId: string;
    flags: Record<string, boolean>;
    /** Ids offered when adding an entry, with a readable label */
    suggestions?: { id: string; label: string }[];
    placeholder?: string;
    onChange(flags: Record<string, boolean>): void;
}

/** Editor for a `Record<string, boolean>`: one on/off row per key, and an input to add a key */
export const FlagsEditor = (props: FlagsEditorProps): React.ReactNode => {
    const [newId, setNewId] = React.useState('');
    const labels = new Map((props.suggestions ?? []).map(s => [s.id, s.label]));
    const listId = `${props.inputId}-suggestions`;
    const entries = Object.entries(props.flags);

    const set = (id: string, on: boolean): void => props.onChange({ ...props.flags, [id]: on });
    const remove = (id: string): void => {
        const next = { ...props.flags };
        delete next[id];
        props.onChange(next);
    };
    const add = (): void => {
        const id = newId.trim();
        if (id !== '' && !(id in props.flags)) {
            set(id, true);
        }
        setNewId('');
    };

    return (
        <div className='config-flags'>
            {entries.map(([id, on]) => (
                <div className='config-flags-row' key={id}>
                    <input type='checkbox' className='theia-input' id={`${props.inputId}-${id}`} checked={on} onChange={e => set(id, e.target.checked)} />
                    <label htmlFor={`${props.inputId}-${id}`} title={id}>
                        {labels.get(id) ?? id}
                        {labels.has(id) && <span className='config-control-note'> {id}</span>}
                    </label>
                    <button
                        type='button'
                        className='theia-button secondary config-icon-button'
                        title={nls.localizeByDefault('Remove')}
                        onClick={() => remove(id)}
                    >
                        <span className='codicon codicon-close' />
                    </button>
                </div>
            ))}
            {props.suggestions && props.suggestions.length > 0 && (
                <datalist id={listId}>
                    {props.suggestions
                        .filter(s => !(s.id in props.flags))
                        .map(s => (
                            <option key={s.id} value={s.id}>
                                {s.label}
                            </option>
                        ))}
                </datalist>
            )}
            <div className='config-string-list-add'>
                <input
                    id={props.inputId}
                    type='text'
                    className='theia-input'
                    list={listId}
                    placeholder={props.placeholder}
                    value={newId}
                    onChange={e => setNewId(e.target.value)}
                    onKeyDown={e => e.key === 'Enter' && add()}
                />
                <button type='button' className='theia-button secondary' disabled={newId.trim() === '' || newId.trim() in props.flags} onClick={add}>
                    {nls.localizeByDefault('Add')}
                </button>
            </div>
        </div>
    );
};

/** List of shown/hidden views or view containers, ids suggested from the running IDE */
export const ViewTogglesControl = (props: ControlProps): React.ReactNode => {
    const kind = props.props?.source === 'containers' ? 'containers' : 'views';
    const value = effectiveValue(props);
    const flags = value !== null && typeof value === 'object' ? (value as Record<string, boolean>) : {};
    return (
        <FlagsEditor
            inputId={props.inputId}
            flags={flags}
            suggestions={props.services.viewIds(kind)}
            placeholder={
                kind === 'views'
                    ? nls.localize('yukibana/authoring/configEditor/viewIdPlaceholder', 'View id')
                    : nls.localize('yukibana/authoring/configEditor/containerIdPlaceholder', 'View container id')
            }
            onChange={props.onChange}
        />
    );
};
