/**
 * SPDX-License-Identifier: MIT
 */
import * as z from 'zod';
import { projectIdSchema } from './assignment.js';

/**
 * The version of the exam settings this package reads and writes. Named apart from `SCHEMA_VERSION` (`common.ts`), which
 * is `yukibana.json`'s: the two files change for different reasons, and an IDE that reads one may be older than the other.
 * A new shape gets a new number, never a silent reinterpretation; an IDE refuses settings of a version it does not know.
 */
export const EXAM_SETTINGS_VERSION = 1;

/**
 * One student's settings for one exam sitting, as the registry's `GET /api/exams/:id/settings` returns them (contract 1 of
 * `docs/exams/design.md`). Another backend can serve them in place of the registry: this schema is the whole contract.
 *
 * They are per student: the times are this student's own, extra time included, so the IDE never adds anything to them.
 * Every time is an ISO 8601 date-time in UTC with a `Z` (an offset such as `+01:00` is refused), as the registry writes
 * them, so that two IDEs never read one instant differently.
 *
 * The IDE keeps them outside the workspace, which the student can edit, and refetches them when the project opens and
 * every `refreshAfterSec`: that polling is how a delay, an extension or a removal reaches a running IDE, with or without
 * telemetry. Unknown fields are dropped, so the registry may add fields without a new version.
 */
export const examSettingsSchema = z.object({
    /** Always `EXAM_SETTINGS_VERSION`. */
    version: z.literal(EXAM_SETTINGS_VERSION),
    /** The registry's id of the sitting (the `exam` row), not of the project; a project may have several sittings. */
    examId: z.uuid(),
    /** The project the sitting is of: the starter downloaded and the submissions sent are this project's. Lowercased. */
    projectId: projectIdSchema,
    /** The sitting's title, for the IDE's banner. Not unique. */
    title: z.string(),
    /** Bumped by the registry on any change to this student's settings, so the IDE can tell new settings from a repeat. Never decreases. */
    revision: z.int().nonnegative(),
    /** The registry's clock when it answered. The IDE's countdown uses the difference with the laptop's clock, never the laptop's clock alone. */
    serverTime: z.iso.datetime(),
    /** How often, in seconds, the IDE refetches these settings while the project is open. */
    refreshAfterSec: z.int().positive(),
    /** This student's own times, extra time included. The registry's clock decides; the IDE only warns and submits on time. */
    timings: z.object({
        /** From when the student can download the starter and work. */
        start: z.iso.datetime(),
        /** When the IDE warns for the last time and, with `submission.autoSubmit`, submits. A submission after it is late. */
        deadline: z.iso.datetime(),
        /** After it the registry refuses submissions. An exam always closes, so it is required; by default `deadline` + 5 minutes, room for a slow upload. */
        closesAt: z.iso.datetime(),
    }),
    /** What the IDE does about the deadline. */
    submission: z.object({
        /** Whether the IDE snapshots the project and submits it at `timings.deadline` (marked `auto`), retrying while offline. */
        autoSubmit: z.boolean(),
        /** Seconds before `timings.deadline` at which the IDE warns, such as `[900, 300, 60]`. Any order; empty means no warning. */
        warnBeforeSec: z.array(z.int().positive()),
    }),
    /**
     * Live telemetry for this sitting, or `null` for none. Non-null is the only switch: the IDE asks for consent and connects
     * when it is, and never otherwise (`yukibana.json` no longer has a say, design decision 3). A collector that cannot be
     * reached never blocks the exam.
     */
    telemetry: z
        .object({
            /** The exam session's student endpoint on the collector, `ws:` or `wss:` (`ws:` only in development). */
            websocketURL: z.url({ protocol: /^wss?$/ }),
            /** The student JWT (`StudentClaims` in `@yukibana/telemetry-protocol`), sent as `Authorization: Bearer` on the upgrade, never in the URL. A secret. */
            token: z.string(),
            /** When `token` stops being worth sending: the IDE refetches the settings before this. */
            expiresAt: z.iso.datetime(),
        })
        .nullable(),
});

/** One student's exam settings, as `examSettingsSchema` returns them once checked. */
export type ExamSettings = z.infer<typeof examSettingsSchema>;
