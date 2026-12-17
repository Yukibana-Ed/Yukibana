/**
 * SPDX-License-Identifier: MIT
 */
import { nls } from '@theia/core';
import * as React from 'react';
import { ControlServices, Path } from '../controls/common';
import { FieldRow } from './field-row';
import { FieldDescriptor, getAt } from './fields';
import { SectionParams } from './layout';
import { ConfigProblem } from './problems';

export interface SectionProps {
    section: SectionParams;
    fields: FieldDescriptor[];
    // oxlint-disable-next-line typescript/no-explicit-any
    values: any;
    /** Problems by the key of the field they belong to */
    problems: Map<string, ConfigProblem[]>;
    services: ControlServices;
    // oxlint-disable-next-line typescript/no-explicit-any
    onChange: (path: Path, value: any) => void;
}
interface SectionState {}

export class Section extends React.Component<SectionProps, SectionState> {
    constructor(props: SectionProps) {
        super(props);
        this.state = {};
    }

    override render(): React.ReactNode {
        if (this.props.fields.length === 0) {
            return undefined;
        }
        const title = nls.localize(`yukibana/authoring/configEditor/section/${this.props.section.id}`, this.props.section.title);
        const classes = ['config-section-settings'];
        if (this.props.section.bulkToggle ?? false) {
            classes.push('bulk-toggle');
        }
        return (
            <section className='config-section'>
                <h2>{title}</h2>

                <div className={classes.join(' ')}>{this.props.fields.map(f => this.renderFieldRow(f))}</div>
            </section>
        );
    }

    protected renderFieldRow(field: FieldDescriptor): React.ReactNode {
        const value = getAt(this.props.values, field.path);
        const problems = this.props.problems.get(field.key) ?? [];
        return (
            <FieldRow key={`row-${field.key}`} services={this.props.services} onChange={v => this.props.onChange(field.path, v)} field={field} value={value} problems={problems} />
        );
    }
}
