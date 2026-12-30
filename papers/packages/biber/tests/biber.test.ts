import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { biber, fixture } from './support.ts';

/** The bytes of `tests/years/<path>` (each year's document, made by that year's biblatex, and its biber's .bbl). */
function year(path: string): Uint8Array {
    return new Uint8Array(readFileSync(new URL(`years/${path}`, import.meta.url)));
}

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

    it('deletes the .bbl of a control file that LaTeX stopped writing, as biber does', () => {
        if (biber === null) return;
        const b = biber();
        const bcf = fixture('repeat/main.bcf');
        b.setFile('refs.bib', fixture('repeat/refs.bib'));
        b.setFile('main.bcf', bcf);
        expect(b.run('main.bcf').output).toBe('written');
        b.setFile('main.bcf', bcf.slice(0, Math.floor(bcf.length / 2)));
        const r = b.run('main.bcf');
        expect(r.exit).toBe(2);
        expect(r.output).toBe('deleted');
        expect(r.blg).toContain('ERROR - main.bcf is malformed, last biblatex run probably failed. Deleted main.bbl');
        b.close();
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

    it("makes each TeX Live year's .bbl when told the year, in one session", () => {
        if (biber === null) return;
        const b = biber();
        b.setFile('refs.bib', year('refs.bib'));
        for (const y of ['2025', '2020', '2024', '2022', '2021', '2023']) {
            b.setOption('texlive_year', y);
            b.setFile('main.bcf', year(`${y}/main.bcf`));
            const r = b.run('main.bcf');
            expect(r.exit).toBe(0);
            expect(r.bbl).toEqual(year(`${y}/expected.bbl`));
        }
        b.setFile('main.bcf', year('2020/main.bcf'));
        b.setOption('texlive_year', '2025');
        const refused = b.run('main.bcf');
        expect(refused.exit).toBe(2);
        expect(refused.blg).toContain('Found biblatex control file version 3.7, expected version 3.11.');
        b.close();
    });
});
