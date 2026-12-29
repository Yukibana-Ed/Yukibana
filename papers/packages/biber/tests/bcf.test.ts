import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { biblatexVersion, controlFacts, controlKey, texLiveYear, unsupported } from '../ts/index.ts';
import { biber, fixture } from './support.ts';

const bcf = fixture('repeat/main.bcf');
const text = new TextDecoder().decode(bcf);

/** The citekey lines of a control file's section 0. */
function cites(s: string): string[] {
    return s.split('\n').filter(l => l.includes('<bcf:citekey'));
}

/** `text` with its citekey elements replaced by `lines`. */
function withCites(lines: readonly string[]): string {
    const all = text.split('\n');
    const first = all.findIndex(l => l.includes('<bcf:citekey'));
    const rest = all.filter(l => !l.includes('<bcf:citekey'));
    rest.splice(first, 0, ...lines);
    return rest.join('\n');
}

const cite = (order: number, intorder: number, key: string, nocite = false): string =>
    `    <bcf:citekey order="${order}" intorder="${intorder}"${nocite ? ' nocite="1"' : ''}>${key}</bcf:citekey>`;

describe('the facts of a control file', () => {
    it('are its versions and data sources', () => {
        expect(controlFacts(text)).toEqual({
            format: '3.11',
            biblatex: '3.23',
            sources: [{ section: '0', type: 'file', datatype: 'bibtex', glob: false, name: 'refs.bib' }],
        });
        expect(unsupported(controlFacts(text))).toBeNull();
    });

    it('name what this biber cannot make', () => {
        expect(unsupported(controlFacts(text.replace('bltxversion="3.23"', 'bltxversion="3.21"')))).toBeNull();
        expect(unsupported(controlFacts(text.replace('bltxversion="3.23"', 'bltxversion="3.18"')))).toBe('biblatex 3.18');
        expect(unsupported(controlFacts(text.replace('bltxversion="3.23"', 'bltxversion="3.18"')), '2024')).toBeNull();
        expect(unsupported(controlFacts(text), '2019')).toBe('TeX Live 2019');
        expect(unsupported(controlFacts(text.replace('datatype="bibtex" glob', 'datatype="biblatexml" glob')))).toBe('a biblatexml data source');
        expect(unsupported(controlFacts(text.replace('glob="false"', 'glob="true"')))).toBe('the data source pattern refs.bib');
        expect(unsupported(controlFacts('not xml'))).toBe('a control file without a biblatex version');
        expect(texLiveYear('3.19')).toBe('2023');
        expect(texLiveYear('9.9')).toBeNull();
        expect(biblatexVersion('\\def\\abx@version{3.20}\n\\def\\abx@date{2024/03/21}')).toBe('3.20');
        expect(biblatexVersion('no version')).toBeNull();
    });

    it('unescape the names of data sources', () => {
        const facts = controlFacts(text.replace('>refs.bib<', '>a&amp;b&#x20;c.bib<'));
        expect(facts.sources[0]?.name).toBe('a&b c.bib');
    });
});

describe('the key of a control file', () => {
    it('leaves out a citation of a key cited before, and a nocite that a later cite makes a citation', () => {
        const key = controlKey(text);
        expect(cites(key)).toEqual([cite(1, 1, 'nocited'), cite(2, 1, 'lamport'), cite(3, 1, 'knuth'), cite(4, 1, 'goossens')]);
        expect(controlKey(key)).toBe(key);
    });

    it('is the same for the same citations in another order of repeats', () => {
        const other = withCites([cite(1, 1, 'nocited', true), cite(2, 1, 'lamport'), cite(3, 1, 'knuth'), cite(4, 1, 'goossens'), cite(5, 1, 'nocited'), cite(6, 1, 'lamport')]);
        expect(controlKey(other)).toBe(controlKey(text));
    });

    it('differs when a citation is new, moves, or a nocite stays a nocite', () => {
        const base = controlKey(text);
        expect(controlKey(withCites([...cites(text), cite(7, 1, 'other')]))).not.toBe(base);
        // A citation before the others moves every later order number.
        expect(controlKey(withCites([cite(1, 1, 'knuth'), ...cites(text).map(l => l.replace(/order="(\d+)"/, (_m, n: string) => `order="${Number(n) + 1}"`))]))).not.toBe(base);
        // Without the later \cite, nocited stays a \nocite.
        expect(controlKey(withCites(cites(text).filter(l => !(l.includes('>nocited<') && !l.includes('nocite="1"')))))).not.toBe(base);
    });

    it('keeps every "*", and the citations of a dynamic set', () => {
        const all = withCites([cite(1, 1, '*', true), cite(2, 1, '*', true)]);
        expect(controlKey(all)).toBe(all);
        const set = withCites(['    <bcf:citekey type="set" members="knuth,lamport">s</bcf:citekey>', cite(1, 1, 's'), cite(2, 1, 's')]);
        expect(controlKey(set)).toBe(set);
    });

    it('keeps the elements of each section element apart', () => {
        const two = text.replace(/(<bcf:section number="0">[\s\S]*?<\/bcf:section>)/, `$1\n  <bcf:section number="0">\n${cite(7, 1, 'knuth')}\n  </bcf:section>`);
        expect(cites(controlKey(two))).toHaveLength(5);
    });
});

describe.runIf(biber !== null)('biber on control files of one key', () => {
    it('writes the same .bbl, which is biber 2.24 own', () => {
        const make = biber;
        if (make === null) return;
        const run = (control: string): Uint8Array => {
            const b = make();
            b.setFile('refs.bib', fixture('repeat/refs.bib'));
            b.setFile('main.bcf', new TextEncoder().encode(control));
            const r = b.run('main.bcf');
            b.close();
            expect(r.exit).toBe(0);
            return r.bbl;
        };
        const expected = new Uint8Array(readFileSync(new URL('fixtures/repeat/main.bbl', import.meta.url)));
        expect(run(text)).toEqual(expected);
        expect(run(controlKey(text))).toEqual(expected);
        const other = withCites([cite(1, 1, 'nocited', true), cite(2, 1, 'lamport'), cite(3, 1, 'knuth'), cite(4, 1, 'goossens'), cite(5, 1, 'nocited'), cite(6, 1, 'lamport')]);
        expect(run(other)).toEqual(expected);
    });
});
