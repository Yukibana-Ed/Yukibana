/** An in-memory collector for the integration suite: what the management
 *  API of contract 2 promises (docs/exams/design.md), and a record of every
 *  call, so a suite can say how many sessions were made and what each
 *  `PATCH` carried. It keeps the rules the real one has that the registry
 *  depends on: `POST` idempotent on `externalId`; a roster replaced whole;
 *  after the end, a `PATCH` that changes anything but the title is a 409;
 *  an `endTime` not after now ends the session. `down` makes every call
 *  fail as an unreachable collector does.
 */

import type { ExamSessionApi } from '@yukibana/telemetry-protocol';
import { CollectorConflict, CollectorNotFound, CollectorUnavailable, type Collector } from '../../src/lib/server/collector.js';

interface Held {
    readonly id: string;
    readonly externalId: string;
    title: string;
    students: ExamSessionApi.Student[];
    readonly publicKey: ExamSessionApi.PublicKey;
    startTime: number;
    endTime: number;
    ended: boolean;
}

/** One call the collector received, as it received it. */
export type Call =
    | { readonly method: 'create'; readonly body: ExamSessionApi.CreateRequest }
    | { readonly method: 'edit'; readonly id: string; readonly body: ExamSessionApi.EditRequest }
    | { readonly method: 'status' | 'archive' | 'delete'; readonly id: string };

export interface FakeCollector extends Collector {
    /** Every call, in order, those refused included. */
    readonly calls: Call[];
    /** Every session, by id. */
    readonly sessions: Map<string, Held>;
    /** While true, every call fails with `CollectorUnavailable` (and is still recorded). */
    down: boolean;
}

export function fakeCollector(now: () => number = Date.now): FakeCollector {
    const sessions = new Map<string, Held>();
    const calls: Call[] = [];
    const held = (id: string): Held => {
        const s = sessions.get(id);
        if (s === undefined) throw new CollectorNotFound(`collector: no session ${id}`);
        if (!s.ended && s.endTime <= now()) s.ended = true;
        return s;
    };
    const statusOf = (s: Held): ExamSessionApi.Status => ({
        state: s.ended ? 'ended' : s.startTime <= now() ? 'open' : 'scheduled',
        connected: 0,
        expected: s.students.length,
        expiresAt: s.endTime + 30 * 24 * 3_600_000,
    });
    const fake: FakeCollector = {
        calls,
        sessions,
        down: false,
        async create(body) {
            calls.push({ method: 'create', body: structuredClone(body) });
            if (fake.down) throw new CollectorUnavailable('collector: POST /api/v1/sessions could not be reached');
            let s = [...sessions.values()].find(x => x.externalId === body.externalId);
            if (s === undefined) {
                s = {
                    id: crypto.randomUUID(),
                    externalId: body.externalId,
                    title: body.title,
                    students: body.students,
                    publicKey: body.publicKey,
                    startTime: body.startTime,
                    endTime: body.endTime,
                    ended: false,
                };
                sessions.set(s.id, s);
            }
            return {
                id: s.id,
                websocketURL: `wss://collector.test/ws/student/${s.id}`,
                dashboardURL: `https://collector.test/sessions/${s.id}/`,
                expiresAt: s.endTime + 30 * 24 * 3_600_000,
            };
        },
        async edit(id, body) {
            calls.push({ method: 'edit', id, body: structuredClone(body) });
            if (fake.down) throw new CollectorUnavailable(`collector: PATCH /api/v1/sessions/${id} could not be reached`);
            const s = held(id);
            if (s.ended && Object.keys(body).some(k => k !== 'title')) throw new CollectorConflict(`collector: PATCH /api/v1/sessions/${id} answered 409: the session has ended`);
            if (body.title !== undefined) s.title = body.title;
            if (body.students !== undefined) s.students = body.students;
            if (body.startTime !== undefined) s.startTime = body.startTime;
            if (body.endTime !== undefined) {
                s.endTime = body.endTime;
                if (body.endTime <= now()) s.ended = true;
            }
            return statusOf(s);
        },
        async status(id) {
            calls.push({ method: 'status', id });
            if (fake.down) throw new CollectorUnavailable(`collector: GET /api/v1/sessions/${id} could not be reached`);
            return statusOf(held(id));
        },
        async archive(id) {
            calls.push({ method: 'archive', id });
            throw new CollectorConflict(`collector: no archive for ${id} in the fake`);
        },
        async delete(id) {
            calls.push({ method: 'delete', id });
            sessions.delete(id);
        },
    };
    return fake;
}
