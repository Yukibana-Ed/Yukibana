/**
 * SPDX-License-Identifier: MIT
 */
import * as React from 'react';
import { ControlServices, Path } from '../controls/common';
import { FieldDescriptor } from './fields';
import { SECTIONS } from './layout';
import { ConfigProblem, groupByField } from './problems';
import { ProblemsBar } from './problems-bar';
import { Section } from './section';

export interface ConfigFormProps {
    fields: FieldDescriptor[];
    // oxlint-disable-next-line typescript/no-explicit-any
    values: any;
    problems: readonly ConfigProblem[];
    services: ControlServices;
    // oxlint-disable-next-line typescript/no-explicit-any
    onChange: (path: Path, value: any) => void;
    onRevealInText: (problem: ConfigProblem) => void;
}

export const ConfigForm = ({ fields, values, problems, services, onChange, onRevealInText }: ConfigFormProps) => {
    const { byField } = groupByField(problems, fields);
    return (
        <div className='yukibana-config-form'>
            <div className='config-form-sections'>
                {SECTIONS.map(section => (
                    <Section
                        key={section.id}
                        section={section}
                        fields={fields.filter(f => f.section === section.id)}
                        values={values}
                        problems={byField}
                        services={services}
                        onChange={onChange}
                    />
                ))}
            </div>
            <ProblemsBar problems={problems} fields={fields} onRevealInText={onRevealInText} />
        </div>
    );
};
