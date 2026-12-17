/**
 * SPDX-License-Identifier: MIT
 */
import { fieldOf } from '@yukibana/config/issues';
import * as React from 'react';
import { CONTROLS } from '../controls';
import { ControlServices } from '../controls/common';
import { FieldDescriptor } from './fields';
import { capitalize, ConfigProblem } from './problems';

export interface FieldRowProps {
    services: ControlServices;
    // oxlint-disable-next-line typescript/no-explicit-any
    onChange: (value: any) => void;
    field: FieldDescriptor;
    // oxlint-disable-next-line typescript/no-explicit-any
    value: any;
    /** Problems with this setting, or with something inside it (`hidden[2]`) */
    problems: ConfigProblem[];
}

export const FieldRow = ({ services, onChange, field, value, problems }: FieldRowProps) => {
    const Control = CONTROLS[field.control];
    const inputId = `config-field-input-${field.key}`;
    const classes = ['config-field-row'];
    if (field.control === 'toggle') {
        classes.push('boolean');
    }
    return (
        <div className={classes.join(' ')} id={`config-field-${field.key}`} data-severity={severityOf(problems)}>
            <label className='config-field-label' htmlFor={inputId}>
                {field.label}
            </label>
            <div className='config-field'>
                {field.description && <p className='config-field-description'>{field.description}</p>}
                <Control inputId={inputId} path={field.path} schema={field.schema} value={value} services={services} onChange={onChange} props={field.props} />
            </div>
            {problems.map((problem, i) => (
                <div key={i} className='config-field-problem' data-severity={problem.severity}>
                    <span className={`codicon codicon-${problem.severity}`} /> {rowMessage(field, problem)}
                </div>
            ))}
        </div>
    );
};

function severityOf(problems: readonly ConfigProblem[]): 'error' | 'warning' | undefined {
    if (problems.some(p => p.severity === 'error')) {
        return 'error';
    }
    return problems.length > 0 ? 'warning' : undefined;
}

/** The message under the row: names the part of the setting when the problem is deeper (`[2] matches nothing`) */
function rowMessage(field: FieldDescriptor, problem: ConfigProblem): string {
    if (problem.standalone) {
        return problem.message;
    }
    if (problem.path.length <= field.path.length) {
        return capitalize(problem.message);
    }
    const sub = fieldOf(problem.path.slice(field.path.length));
    return `${sub}: ${problem.message}`;
}
