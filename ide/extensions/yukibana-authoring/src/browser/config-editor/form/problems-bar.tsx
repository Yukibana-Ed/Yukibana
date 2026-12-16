/**
 * SPDX-License-Identifier: MIT
 */
import { nls } from '@theia/core';
import * as React from 'react';
import { FieldDescriptor } from './fields';
import { ConfigProblem, fieldFor, problemSentence } from './problems';

export interface ProblemsBarProps {
    problems: readonly ConfigProblem[];
    fields: readonly FieldDescriptor[];
    /** Shows a problem that has no row in the form (whole file, hidden or unknown settings) in the text */
    onRevealInText(problem: ConfigProblem): void;
}

/** Pinned under the form: counts, and every problem, each linking to its setting */
export const ProblemsBar = ({ problems, fields, onRevealInText }: ProblemsBarProps): React.ReactNode => {
    const [open, setOpen] = React.useState(true);
    const errors = problems.filter(p => p.severity === 'error').length;
    const warnings = problems.length - errors;

    const reveal = (problem: ConfigProblem): void => {
        const field = fieldFor(problem.path, fields);
        const row = field && document.getElementById(`config-field-${field.key}`);
        if (row) {
            row.scrollIntoView({ block: 'center', behavior: 'smooth' });
            row.querySelector<HTMLElement>('input, select, textarea, button')?.focus({ preventScroll: true });
        } else {
            onRevealInText(problem);
        }
    };

    if (problems.length === 0) {
        return (
            <div className='config-problems-bar' data-state='ok'>
                <span className='codicon codicon-pass' /> {nls.localize('yukibana/authoring/configEditor/noProblems', 'No problems')}
            </div>
        );
    }
    return (
        <div className='config-problems-bar' data-state={errors > 0 ? 'error' : 'warning'}>
            <button type='button' className='config-problems-summary' onClick={() => setOpen(!open)} aria-expanded={open}>
                <span className={`codicon codicon-chevron-${open ? 'down' : 'right'}`} />
                <span className='codicon codicon-error' /> {errors}
                <span className='codicon codicon-warning' /> {warnings}
            </button>
            {open && (
                <ul className='config-problems-list'>
                    {problems.map((problem, i) => (
                        <li key={i} data-severity={problem.severity}>
                            <a href='#' onClick={e => (e.preventDefault(), reveal(problem))}>
                                <span className={`codicon codicon-${problem.severity}`} /> {problemSentence(problem)}
                            </a>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
};
