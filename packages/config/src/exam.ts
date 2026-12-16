import * as z from 'zod';
import { projectIdSchema } from './assignment.js';

export const EXAM_SETTINGS_VERSION = 1;

const timingsSchema = z.object({
    start: z.iso.datetime().describe('Start time of the exam sitting'),
    deadline: z.iso.datetime().describe('End time of the exam sitting; submissions are still accepted as late until `closesAt`'),
    closesAt: z.iso.datetime().nullable().describe('Time after which submission are no longer accepted'),
});

const submissionSchema = z.object({
    autoSubmit: z.boolean().describe('If enabled, the IDE will auto-submit the project just before the deadline'),
    warnBeforeSec: z.array(z.int().positive()).describe('When the IDE should warn about the deadline getting close'),
});

const telemetrySchema = z.object({
    url: z.url({ protocol: /^wss?$/ }).describe('URL of the telemetry server endpoint'),
    token: z.string().describe('User-specific connection token'),
    expiresAt: z.iso.datetime().describe('Expiration time of these connection settings; the IDE should refetch new credentials before they expire'),
});

export const examSettingsSchema = z.object({
    version: z.literal(EXAM_SETTINGS_VERSION),
    examId: z.uuid().describe('Unique ID of the exam sitting'),
    projectId: projectIdSchema,
    title: z.string().describe('Title of the exam'),
    revision: z.int().nonnegative().describe('Bumped on any changes to these settings'),
    serverTime: z.iso.datetime().describe('Current time of the server to synchronize countdowns'),
    refreshAfterSec: z.int().positive().describe('How often the IDE should refetch these settings'),
    timings: timingsSchema,
    submission: submissionSchema,
    telemetry: telemetrySchema.nullable(),
});

export type ExamSettings = z.infer<typeof examSettingsSchema>;
