import { describe, expect, it } from 'vitest';
import { BIBER_BUILD, BIBER_MODULE, biberAssetKey, biberUrl, requestedBiberBuild } from '#lib/biber-assets.ts';

describe("biber's assets", () => {
    it('are the module of one build', () => {
        expect(biberAssetKey(BIBER_MODULE)).toBe(`biber/${BIBER_BUILD}/biber.wasm`);
        expect(biberAssetKey('biber.wasm', '0.2.0')).toBe('biber/0.2.0/biber.wasm');
        expect(biberAssetKey('../secret')).toBeNull();
    });

    it('are asked for by build, which every address names', () => {
        expect(requestedBiberBuild(new URL(biberUrl(BIBER_MODULE), 'https://x.test').searchParams)).toBe(BIBER_BUILD);
        expect(requestedBiberBuild(new URLSearchParams())).toBeNull();
        expect(requestedBiberBuild(new URLSearchParams({ build: '../x' }))).toBeNull();
    });

    it('name the version of packages/biber, which the Assets workflow builds and uploads', async () => {
        const { default: pkg } = await import('../../../packages/biber/package.json', { with: { type: 'json' } });
        expect(pkg.version).toBe(BIBER_BUILD);
    });
});
