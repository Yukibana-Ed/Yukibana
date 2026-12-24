import { test, expect, vi } from 'vitest';
import { configOf } from '../src/lib/server/env';

const base: Cloudflare.Env = {
    DATABASE_URL: 'postgres://yukibana_app@db/postgres',
    PUBLIC_SUPABASE_URL: 'https://x.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x',
    S3_ENDPOINT: 'https://s3.example',
    S3_BUCKET: 'b',
    S3_REGION: 'auto',
    S3_ACCESS_KEY_ID: 'id',
    S3_SECRET_ACCESS_KEY: 'secret',
    SUBMISSION_MAX_BYTES: '1024',
    RELEASE_MAX_BYTES: '2048',
};
const app = { GITHUB_APP_CLIENT_ID: 'Iv1.abc', GITHUB_APP_CLIENT_SECRET: 'shh', GITHUB_APP_SLUG: 'yukibana-cloud' };

test('linking to GitHub is off when the GitHub App is not configured, and that is not an error', () => {
    expect(configOf(base).github).toBeNull();
    expect(configOf({ ...base, GITHUB_APP_CLIENT_ID: '', GITHUB_APP_CLIENT_SECRET: '', GITHUB_APP_SLUG: '' }).github).toBeNull();
});

test('a GitHub App with all three values is on', () => {
    expect(configOf({ ...base, ...app }).github).toEqual({ clientId: 'Iv1.abc', clientSecret: 'shh', slug: 'yukibana-cloud' });
});

test('a GitHub App configured by halves leaves linking off and says what is missing, without taking the rest of the site down', () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => void logged.push(line));
    try {
        expect(configOf({ ...base, GITHUB_APP_CLIENT_ID: 'Iv1.abc', GITHUB_APP_SLUG: 'yukibana-cloud' }).github).toBeNull();
        expect(configOf({ ...base, ...app, GITHUB_APP_SLUG: '' }).github).toBeNull();
    } finally {
        spy.mockRestore();
    }
    expect(logged[0]).toMatch(/GITHUB_APP_CLIENT_SECRET is not set, so linking to GitHub is off/);
    expect(logged[1]).toMatch(/GITHUB_APP_SLUG is not set/);
});

test('exams are off unless EXAMS_ENABLED says true, and a value that is neither is off and said so', () => {
    expect(configOf(base).examsEnabled).toBe(false);
    expect(configOf({ ...base, EXAMS_ENABLED: 'false' }).examsEnabled).toBe(false);
    expect(configOf({ ...base, EXAMS_ENABLED: '0' }).examsEnabled).toBe(false);
    expect(configOf({ ...base, EXAMS_ENABLED: 'true' }).examsEnabled).toBe(true);
    expect(configOf({ ...base, EXAMS_ENABLED: '1' }).examsEnabled).toBe(true);
    const logged: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => void logged.push(line));
    try {
        expect(configOf({ ...base, EXAMS_ENABLED: 'yes' }).examsEnabled).toBe(false);
    } finally {
        spy.mockRestore();
    }
    expect(logged[0]).toMatch(/EXAMS_ENABLED is "yes", which is neither true nor false, so it is off/);
});

const KEY = JSON.stringify({ kty: 'OKP', crv: 'Ed25519', d: 'fA2xu3N_92QyUOfmdC4eeRgoYcZUjBx0MOsW0S-Uk9c', x: 'PRbjeRP3a9qRVE4VeFouJd2sB351jgnRd3n9DYZkU9U', kid: 'k1' });
const proctoring = { TELEMETRY_API_URL: 'https://telemetry.example/', TELEMETRY_API_KEY: 'tenant-key', EXAM_SIGNING_KEY: KEY };

test('proctoring is off when none of its three values is set, and that is not an error', () => {
    expect(configOf(base).telemetry).toBeNull();
    expect(configOf({ ...base, TELEMETRY_API_URL: '', TELEMETRY_API_KEY: '', EXAM_SIGNING_KEY: '' }).telemetry).toBeNull();
});

test('proctoring with all three values is on, the address without its trailing slash', () => {
    expect(configOf({ ...base, ...proctoring }).telemetry).toEqual({
        apiUrl: 'https://telemetry.example',
        apiKey: 'tenant-key',
        signingKey: { kty: 'OKP', crv: 'Ed25519', d: 'fA2xu3N_92QyUOfmdC4eeRgoYcZUjBx0MOsW0S-Uk9c', x: 'PRbjeRP3a9qRVE4VeFouJd2sB351jgnRd3n9DYZkU9U', kid: 'k1' },
    });
});

test('proctoring configured by halves, or with a key that is not a private Ed25519 JWK, is off and said so, never quoting the key', () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => void logged.push(line));
    try {
        expect(configOf({ ...base, TELEMETRY_API_URL: 'https://telemetry.example' }).telemetry).toBeNull();
        expect(configOf({ ...base, ...proctoring, EXAM_SIGNING_KEY: KEY.replace(/"d":"[^"]+",/, '') }).telemetry).toBeNull();
    } finally {
        spy.mockRestore();
    }
    expect(logged[0]).toMatch(/TELEMETRY_API_KEY and EXAM_SIGNING_KEY is not set, so proctoring is off/);
    expect(logged[1]).toMatch(/no private part.*so proctoring is off/);
    expect(logged.join('\n')).not.toContain('PRbjeRP3');
});
