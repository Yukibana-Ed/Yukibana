/**
 * SPDX-License-Identifier: MIT
 */
import { ControlId } from '../controls/common';

export type SectionId = 'project' | 'helpers' | 'views' | 'advancedViews' | 'files' | 'submission' | 'telemetry' | 'more';

interface FieldHint {
    section: SectionId;
    order: number;
    label?: string;
    control?: ControlId;
    props?: Record<string, unknown>;
}

export const HINTS: Record<string, FieldHint> = {
    kind: {
        section: 'project',
        order: 0,
        label: 'Project kind',
    },
    assignmentFile: {
        section: 'project',
        order: 1,
        control: 'filePicker',
    },
    'features.codeSuggestions': {
        section: 'helpers',
        order: 0,
    },
    'features.squiggles': {
        section: 'helpers',
        order: 1,
        label: 'Error squiggles',
    },
    'layout.widgets.files': {
        section: 'views',
        order: 0,
    },
    'layout.containers': {
        section: 'advancedViews',
        order: 0,
        control: 'viewToggles',
        props: { source: 'containers' },
    },
    'layout.views': {
        section: 'advancedViews',
        order: 1,
        control: 'viewToggles',
        props: { source: 'views' },
    },
    openFiles: {
        section: 'files',
        order: 0,
        control: 'fileList',
    },
    readOnly: {
        section: 'files',
        order: 1,
        control: 'globList',
    },
    hidden: {
        section: 'files',
        order: 2,
        control: 'globList',
        props: { warnOnNoMatch: true },
    },
    'submission.maxBytes': {
        section: 'submission',
        order: 5,
        control: 'bytesAsMiB',
    },
};

export interface SectionParams {
    id: SectionId;
    title: string;
    bulkToggle?: boolean;
}

export const SECTIONS: SectionParams[] = [
    { id: 'project', title: 'Project' },
    { id: 'helpers', title: 'Helpers', bulkToggle: true },
    { id: 'views', title: 'Views', bulkToggle: true },
    { id: 'advancedViews', title: 'Advanced Views' },
    { id: 'files', title: 'Files' },
    { id: 'submission', title: 'Submission' },
    { id: 'telemetry', title: 'Telemetry' },
    { id: 'more', title: 'More' },
];
