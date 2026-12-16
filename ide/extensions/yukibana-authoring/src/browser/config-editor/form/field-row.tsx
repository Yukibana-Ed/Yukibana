/**
 * SPDX-License-Identifier: MIT
 */
import * as React from 'react';
import { CONTROLS } from '../controls';
import { ControlServices } from '../controls/common';
import { FieldDescriptor } from './fields';

export interface FieldRowProps {
    services: ControlServices;
    // oxlint-disable-next-line typescript/no-explicit-any
    onChange: (value: any) => void;
    field: FieldDescriptor;
    // oxlint-disable-next-line typescript/no-explicit-any
    value: any;
    errors: string[];
}

export const FieldRow = ({ services, onChange, field, value, errors }: FieldRowProps) => {
    const Control = CONTROLS[field.control];
    const inputId = `config-field-input-${field.key}`;
    return (
        <div className='config-field-row' id={`config-field-${field.key}`} data-invalid={errors.length > 0}>
            <label className='config-field-label' htmlFor={inputId}>
                {field.label}
            </label>
            {field.description && <p className='config-field-description'>{field.description}</p>}
            <Control inputId={inputId} path={field.path} schema={field.schema} value={value} services={services} onChange={onChange} props={field.props} />
            {errors.map(e => (
                <div key={e} className='config-field-error'>
                    {e}
                </div>
            ))}
        </div>
    );
};
