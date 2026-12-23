/**
 * SPDX-License-Identifier: MIT
 */
import { nls, PreferenceProxy, PreferenceSchema, PreferenceScope } from '@theia/core';
import { DEFAULT_WARNINGS } from './exam-model';

/**
 * Whether the IDE submits by itself at an exam's deadline. The person's own setting, not the exam's (decided
 * 2026-12-22): the exam settings and `yukibana.json` have no say.
 */
export const EXAM_AUTO_SUBMIT_PREFERENCE = 'yukibana.exam.autoSubmit';
/** The warnings before an exam's deadline, in minutes before it. The person's own setting, like the one above. */
export const EXAM_WARNINGS_PREFERENCE = 'yukibana.exam.warnings';

/**
 * The exam preferences, user scope only: a workspace, which the student can edit and the teacher hands out, cannot set
 * them for the person.
 */
export const ExamPreferenceSchema: PreferenceSchema = {
    properties: {
        [EXAM_AUTO_SUBMIT_PREFERENCE]: {
            type: 'boolean',
            default: true,
            scope: PreferenceScope.User,
            description: nls.localize(
                'yukibana/exam/preferences/autoSubmit',
                "Submit your work automatically at an exam's deadline. Whatever this says, the editor becomes read-only at the deadline.",
            ),
        },
        [EXAM_WARNINGS_PREFERENCE]: {
            type: 'array',
            items: { type: 'number', exclusiveMinimum: 0 },
            default: [...DEFAULT_WARNINGS],
            scope: PreferenceScope.User,
            description: nls.localize('yukibana/exam/preferences/warnings', "When to warn you before an exam's deadline, in minutes before it. Empty: no warnings."),
        },
    },
};

/** The values of {@link ExamPreferenceSchema}. */
interface ExamPreferenceValues {
    [EXAM_AUTO_SUBMIT_PREFERENCE]: boolean;
    [EXAM_WARNINGS_PREFERENCE]: number[];
}

/** The injection key of {@link ExamPreferences}, the frontend's proxy to the exam preferences. */
export const ExamPreferences = Symbol('ExamPreferences');
/** The exam preferences as the frontend reads them. */
export type ExamPreferences = PreferenceProxy<ExamPreferenceValues>;
