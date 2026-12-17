import type { JsonWebKey } from 'node:crypto';

export namespace ExamTelemetryAPI {
    export interface Student {
        id: string;
        name: string;
        deadline?: number;
        closesAt?: number;
    }

    export interface CreateRequest {
        /** External ID of the exam to make the request idempotent */
        externalId: string;

        /** Exam title displayed on the dashboard */
        title: string;

        /** List of expected students sitting in the exam */
        students: Student[];

        /** Public key used to sign JWTs */
        publicKey: JsonWebKey;

        /** Start time of the exam */
        startTime: number;

        /** End time of the exam (latest closesAt of all students + margin) */
        endTime: number;
    }

    export interface CreateResponse {
        /** Unique id of the exam session on the telemetry server */
        id: string;

        /** URL the IDE uses to connect to the telemetry server (includes the session ID) */
        websocketURL: string;

        /** URL teachers can use to access the dashboard */
        dashboardURL: string;

        /** Maximum deadline after which the session is automatically deleted, if not already manually deleted */
        expiresAt: number;
    }

    export interface EditRequest {
        title?: string;
        students?: Student[];
        startTime?: number;
        endTime?: number;
    }

    export interface Status {
        state: 'scheduled' | 'open' | 'ended' | 'archived';
        connected: number;
        expected: number;
        expiresAt: number;
        archive?: { size: number; sha256: string };
    }
}
