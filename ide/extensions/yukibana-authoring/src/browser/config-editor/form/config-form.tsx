/**
 * SPDX-License-Identifier: MIT
 */
import * as React from 'react';
import { ControlServices, Path } from '../controls/common';
import { FieldDescriptor } from './fields';
import { SECTIONS } from './layout';
import { Section } from './section';

export interface ConfigFormProps {
    fields: FieldDescriptor[];
    // oxlint-disable-next-line typescript/no-explicit-any
    values: any;
    errors: Map<string, string[]>;
    services: ControlServices;
    // oxlint-disable-next-line typescript/no-explicit-any
    onChange: (path: Path, value: any) => void;
}

export const ConfigForm = ({ fields, values, errors, services, onChange }: ConfigFormProps) => (
    <div className='yukibana-config-form'>
        {SECTIONS.map(section => (
            <Section
                key={section.id}
                section={section}
                fields={fields.filter(f => f.section === section.id)}
                values={values}
                errors={errors}
                services={services}
                onChange={onChange}
            />
        ))}
    </div>
);
