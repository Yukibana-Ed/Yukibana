/**
 * SPDX-License-Identifier: MIT
 */
import type { Exam } from '@yukibana/client';
import type { ExamSettings } from '@yukibana/config';
import type { StoredExam } from './exam-model';

/** The path the frontend reaches the backend's {@link ExamStore} at, one store shared by every window. */
export const examStorePath = '/services/yukibana/exams';
/** The injection key of {@link ExamStore}: the backend's one instance, and the frontend's proxy to it. */
export const ExamStore = Symbol('ExamStore');

/** The person's upcoming and running exams, or why there are none to show. */
export type ExamListing =
    | {
          /** `found`: the registry answered with the list. */
          readonly kind: 'found';
          /** The exams, by their own start; empty when there are none, or the registry has exams off. */
          readonly exams: readonly Exam[];
      }
    | {
          /** `not-logged-in`: no session is kept, or the registry or Auth server refused the one that was. */
          readonly kind: 'not-logged-in';
      }
    | {
          /** `error`: any other failure: the registry could not be reached, or did not answer with a list. */
          readonly kind: 'error';
          /** Why there is no list, in a sentence. */
          readonly reason: string;
      };

/** One student's settings for the exam of a project, or why there are none. */
export type ExamSettingsLookup =
    | {
          /** `found`: settings, checked against `examSettingsSchema` (`parseExamSettings`). */
          readonly kind: 'found';
          /** The settings. */
          readonly settings: ExamSettings;
          /**
           * Where they come from: `registry`, or `file` for the development-only `YUKIBANA_EXAM_SETTINGS` file, whose
           * `serverTime` was written when the file was and so does not correct the clock.
           */
          readonly source: 'registry' | 'file';
      }
    | {
          /** `none`: the project is no exam, the person does not sit it, it starts more than a day from now, or exams are off. */
          readonly kind: 'none';
      }
    | {
          /** `not-logged-in`: no session is kept, or the registry or Auth server refused the one that was. */
          readonly kind: 'not-logged-in';
      }
    | {
          /** `error`: the registry could not be reached, answered an error, or sent settings that do not parse. */
          readonly kind: 'error';
          /** Why, in a sentence. */
          readonly reason: string;
      };

/** What the IDE knows of the exam of one project after asking. */
export interface ExamStoreState {
    /** The copy kept, last good one included when the registry could not be reached; `undefined` when there is none. */
    readonly exam: StoredExam | undefined;
    /** `true` iff this ask got no answer that says anything (offline, logged out, an error): `exam` may be stale. */
    readonly failed: boolean;
    /** Why, when `failed`. */
    readonly reason?: string;
}

/**
 * The IDE's own copy of exam settings, by project id, kept in the IDE's configuration folder and never in the workspace,
 * which the student can edit. Shared by every window.
 */
export interface ExamStore {
    /**
     * Asks for the settings of `projectId`'s exam again, keeps what the answer says to keep (`nextStored`), and returns
     * the copy kept. Never rejects: a store that cannot be written is logged, and the answer is still returned.
     */
    refresh(projectId: string): Promise<ExamStoreState>;
    /** Returns the copy kept for `projectId`, without asking; `undefined` when there is none. */
    stored(projectId: string): Promise<StoredExam | undefined>;
}
