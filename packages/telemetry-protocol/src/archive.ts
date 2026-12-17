/**
 * SPDX-License-Identifier: MIT
 */
import type { ExamSessionApi } from './exam-session-api.js';

/**
 * The version of the archive format, `ArchiveManifest.format`. Public and defined before replay exists, so that an
 * archive kept for years can still be read: a new shape gets a new number, never a silent reinterpretation.
 */
export const ARCHIVE_FORMAT_VERSION = 1;

/**
 * The archive of one exam session (`GET /api/v1/sessions/:id/archive`): a gzipped tar holding, at its root,
 *
 * - `manifest.json`, an `ArchiveManifest`;
 * - `<studentSessionId>/meta.json`, per student session, the collector's journal metadata;
 * - `<studentSessionId>/entries.jsonl`, per student session, one `Envelope` per line exactly as received, with the
 *   collector's `recvTs` (milliseconds since the epoch) added, as the journal stores them.
 *
 * Nothing else is in it. Every time is milliseconds since the epoch.
 */
export interface ArchiveManifest {
    /** Always `ARCHIVE_FORMAT_VERSION` for this shape. */
    format: typeof ARCHIVE_FORMAT_VERSION;
    /** The exam session's id on the collector. */
    examSessionId: string;
    /** The backend's id of the exam (`CreateRequest.externalId`). */
    externalId: string;
    title: string;
    /** The session's times as they were at its end, after every `PATCH`. */
    startTime: number;
    endTime: number;
    /** The roster as it was at the end. A student in it with no student session never connected. */
    students: ExamSessionApi.Student[];
    /** The telemetry protocol version (`PROTOCOL_VERSION`) the envelopes were received in. */
    protocolVersion: number;
    /** Every other file of the archive by its path in it, with its SHA-256 (lowercase hex). */
    files: Record<string, string>;
    /** One per student session: per IDE connection's resumable journal. A student may have several (a second window, a takeover). */
    studentSessions: ArchiveStudentSession[];
}

/** One student session in an archive, with what tells a gap in its journal from an end. */
export interface ArchiveStudentSession {
    /** The student session's id (`Welcome.sessionId`), the name of its directory in the archive. */
    id: string;
    /** The student it belongs to, a roster `id` (the token's `sub`). */
    studentId: string;
    /** The highest sequence number the collector acknowledged. Envelopes the IDE sent after it never arrived: a student offline at the end shows here. */
    lastAckedSeq: number;
    /** Every time the student was connected, in order. `to` is when that connection closed, which is at the latest the session's end. */
    connections: { from: number; to: number }[];
}
