/**
 * SPDX-License-Identifier: MIT
 */
import * as React from 'react';
import { ControlProps, effectiveValue, useCommittedInput } from './common';

const MiB = 1024 * 1024;

/** Number input formatted as MiB but storing bytes */
export const BytesAsMiBControl = (props: ControlProps): React.ReactNode => {
    const value = effectiveValue(props);
    const shown = typeof value === 'number' ? String(Math.round((value / MiB) * 100) / 100) : '';
    const input = useCommittedInput(shown, text => {
        const mib = Number(text);
        if (text.trim() === '' || !Number.isFinite(mib)) {
            return false;
        }
        props.onChange(Math.round(mib * MiB));
    });
    return (
        <div className='config-inline'>
            <input id={props.inputId} type='number' className='theia-input' min={0} step='any' {...input} />
            <span>MiB</span>
        </div>
    );
};
