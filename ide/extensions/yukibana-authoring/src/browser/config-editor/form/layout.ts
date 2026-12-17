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
    /** Not shown in the form: the editor or the build writes it */
    hidden?: boolean;
}

/**
 * Where each setting of the teacher schema goes in the form. Keys are dotted paths.
 * A setting missing here still shows, in "More"; keep this list complete so none does.
 */
export const HINTS: Record<string, FieldHint> = {
    // Set by the editor, not by the teacher
    $schema: { section: 'more', order: 0, hidden: true },
    version: { section: 'more', order: 1, hidden: true },

    // Project
    kind: { section: 'project', order: 0, label: 'Project kind' },
    assignmentFile: { section: 'project', order: 1, label: 'Assignment file', control: 'filePicker' },
    projectId: { section: 'project', order: 2, label: 'Project id', props: { readOnly: true } },

    // Helpers
    'features.codeSuggestions': { section: 'helpers', order: 0, label: 'Code suggestions' },
    'features.squiggles': { section: 'helpers', order: 1, label: 'Error squiggles' },
    'features.codeLenses': { section: 'helpers', order: 2, label: 'Code lenses' },
    'features.ai': { section: 'helpers', order: 3, label: 'AI features' },

    // Views
    'layout.widgets.files': { section: 'views', order: 0, label: 'Files' },
    'layout.widgets.search': { section: 'views', order: 1, label: 'Search' },
    'layout.widgets.vcs': { section: 'views', order: 2, label: 'Source control' },
    'layout.widgets.outline': { section: 'views', order: 3, label: 'Outline' },
    'layout.widgets.debug': { section: 'views', order: 4, label: 'Debug' },
    'layout.widgets.testing': { section: 'views', order: 5, label: 'Testing' },
    'layout.widgets.aiChat': { section: 'views', order: 6, label: 'AI chat' },

    // Advanced views
    'layout.containers': { section: 'advancedViews', order: 0, label: 'View containers', control: 'viewToggles', props: { source: 'containers' } },
    'layout.views': { section: 'advancedViews', order: 1, label: 'Views', control: 'viewToggles', props: { source: 'views' } },

    // Files
    openFiles: { section: 'files', order: 0, label: 'Open files', control: 'fileList' },
    readOnly: { section: 'files', order: 1, label: 'Read-only files', control: 'globList' },
    hidden: { section: 'files', order: 2, label: 'Hidden files', control: 'globList', props: { warnOnNoMatch: true } },

    // Submission
    'submission.include': { section: 'submission', order: 0, label: 'Include', control: 'globList' },
    'submission.exclude': { section: 'submission', order: 1, label: 'Exclude', control: 'globList' },
    'submission.respectGitignore': { section: 'submission', order: 2, label: 'Respect .gitignore' },
    'submission.target': { section: 'submission', order: 3, label: 'Target', control: 'select', props: { options: ['cloud', 'file'] } },
    'submission.filename': { section: 'submission', order: 4, label: 'Archive name' },
    'submission.maxBytes': { section: 'submission', order: 5, label: 'Maximum size', control: 'bytesAsMiB' },

    // Telemetry
    'telemetry.liveTypingStats': { section: 'telemetry', order: 0, label: 'Live typing stats' },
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
