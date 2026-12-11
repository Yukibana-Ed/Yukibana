import { describe, expect, test } from 'vitest';
import { GET as GET_student } from '../src/routes/schema/yukibana_student.json/+server.js';
import { GET as GET_teacher } from '../src/routes/schema/yukibana_teacher.json/+server.js';

describe('the yukibana.json schema', () => {
    test('for teachers is served at the URL it names as its id, to anyone, as a JSON Schema', async () => {
        const response = await GET_teacher({} as Parameters<typeof GET_teacher>[0]);
        expect(response.headers.get('content-type')).toBe('application/schema+json');
        expect(response.headers.get('access-control-allow-origin')).toBe('*');
        const schema = (await response.json()) as { $id: string; required: string[] };
        expect(schema.$id).toBe('https://cloud.yukibana.dev/schema/yukibana_teacher.json');
        expect(schema.required).toEqual(['version']);
    });
    test('for students is served at the URL it names as its id, to anyone, as a JSON Schema', async () => {
        const response = await GET_student({} as Parameters<typeof GET_student>[0]);
        expect(response.headers.get('content-type')).toBe('application/schema+json');
        expect(response.headers.get('access-control-allow-origin')).toBe('*');
        const schema = (await response.json()) as { $id: string; required: string[] };
        expect(schema.$id).toBe('https://cloud.yukibana.dev/schema/yukibana_student.json');
        expect(schema.required).toEqual(['version']);
    });
});
