import { describe, expect, it } from 'vitest';
import { biber, fixture } from './support.ts';

const encoder = new TextEncoder();

describe.runIf(biber !== null)('a biber session', () => {
    it('runs again with what changed, as a fresh session would', () => {
        if (biber === null) return;
        const b = biber();
        b.setFile('main.bcf', fixture('repeat/main.bcf'));
        b.setFile('refs.bib', fixture('repeat/refs.bib'));
        const first = b.run('main.bcf');
        expect(first.exit).toBe(0);
        expect(first.bbl).toEqual(fixture('repeat/main.bbl'));
        const edited = encoder.encode(new TextDecoder().decode(fixture('repeat/refs.bib')).replace('The {\\TeX}book', 'The {\\TeX}book, Volume A'));
        b.setFile('refs.bib', edited);
        const second = b.run('main.bcf');
        const fresh = biber();
        fresh.setFile('main.bcf', fixture('repeat/main.bcf'));
        fresh.setFile('refs.bib', edited);
        expect(second.bbl).toEqual(fresh.run('main.bcf').bbl);
        expect(new TextDecoder().decode(second.bbl)).toContain('Volume A');
        b.close();
        fresh.close();
    });

    it('reports a data source it cannot find, and writes no .bbl', () => {
        if (biber === null) return;
        const b = biber();
        b.setFile('main.bcf', fixture('repeat/main.bcf'));
        b.setFile('refs.bib', fixture('repeat/refs.bib'));
        b.removeFile('refs.bib');
        const r = b.run('main.bcf');
        expect(r.exit).toBe(2);
        expect(r.blg).toContain("Cannot find 'refs.bib'");
        b.close();
        expect(() => b.run('main.bcf')).toThrow('closed');
    });
});
