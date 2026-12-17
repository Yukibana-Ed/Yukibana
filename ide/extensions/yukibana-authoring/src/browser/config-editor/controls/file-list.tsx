/**
 * SPDX-License-Identifier: MIT
 */
import { nls } from '@theia/core';
import * as React from 'react';
import { ControlProps, effectiveValue } from './common';
import { MatchCount } from './glob-list';
import { StringListEditor } from './string-list';

export const MISSING_FILE = (): string => nls.localize('yukibana/authoring/configEditor/missingFile', 'file not found');

/** List of workspace relative file paths */
export const FileListControl = (props: ControlProps): React.ReactNode => {
    const value = effectiveValue(props);
    const items = Array.isArray(value) ? (value as string[]) : [];
    const browse = async (): Promise<void> => {
        const file = await props.services.pickFile();
        if (file !== undefined && !items.includes(file)) {
            props.onChange([...items, file]);
        }
    };
    return (
        <StringListEditor
            inputId={props.inputId}
            items={items}
            placeholder={nls.localize('yukibana/authoring/configEditor/filePlaceholder', 'Path, e.g. src/main.rs')}
            onChange={props.onChange}
            renderExtra={file => <MatchCount pattern={file} services={props.services} missingText={MISSING_FILE()} />}
            renderActions={() => (
                <button type='button' className='theia-button secondary' onClick={() => browse()}>
                    {nls.localizeByDefault('Browse...')}
                </button>
            )}
        />
    );
};
