/**
 * SPDX-License-Identifier: MIT
 */
import { nls } from '@theia/core';
import * as React from 'react';
import { ControlProps, effectiveValue, useCommittedInput } from './common';
import { MISSING_FILE } from './file-list';
import { MatchCount } from './glob-list';

/** One workspace file, selected through a file picker */
export const FilePickerControl = (props: ControlProps): React.ReactNode => {
    const value = effectiveValue(props);
    const path = typeof value === 'string' ? value : '';
    const input = useCommittedInput(path, text => props.onChange(text.trim()));
    const browse = async (): Promise<void> => {
        const file = await props.services.pickFile();
        if (file !== undefined) {
            props.onChange(file);
        }
    };
    return (
        <div className='config-inline'>
            <input id={props.inputId} type='text' className='theia-input' {...input} />
            <button type='button' className='theia-button secondary' onClick={() => browse()}>
                {nls.localizeByDefault('Browse...')}
            </button>
            {path !== '' && <MatchCount pattern={path} services={props.services} missingText={MISSING_FILE()} />}
        </div>
    );
};
