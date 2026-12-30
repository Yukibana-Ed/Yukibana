import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Latex, type LatexResult, type Project } from '../src/index.ts';
import { DiskTree, keptFormat } from '../src/node.ts';
import { biber, ENGINE_TIMEOUT, engine } from './support.ts';

/** A TeX Live 2026 installation: `TEXLIVE_2026`, else /opt/texlive/2026; the tests that need it are skipped when it is
 *  not there. Its biblatex is 3.23, the one biber 2.24 is paired with. */
const TL = process.env['TEXLIVE_2026'] ?? '/opt/texlive/2026';
const HAVE_TL = existsSync(join(TL, 'texmf-dist', 'web2c', 'texmf.cnf'));
/** `BIBER_BENCH=1`: also the document of 1,020 entries, and the times printed. */
const BENCH = process.env['BIBER_BENCH'] === '1';
/** The .bib files of the larger documents: biblatex-examples.bib with entries of the dev corpus. */
const PERF = process.env['BIBER_PERF'] ?? '/home/user/biber-dev/perf';

const AT = '/texlive';
const PROGRAM = `${AT}/bin/wasm/pdftex`;
const FORMAT = '/format/pdflatex.fmt';
const TIME = 1_767_225_600;

const encoder = new TextEncoder();

/** TeX Live 2025's biblatex (3.21): `BIBLATEX_2025`, else the oracle's copy; the test of an installation of another
 *  year, made by putting it over TeX Live 2026's, is skipped when it is not there. */
const BIBLATEX_2025 = process.env['BIBLATEX_2025'] ?? '/opt/biber/2025/biblatex';
const HAVE_2025 = existsSync(join(BIBLATEX_2025, 'biblatex.sty'));

/** The files of the directory `dir`, by their paths under `at`. */
function filesUnder(dir: string, at: string): [string, Uint8Array][] {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter(e => e.isFile())
        .map(e => {
            const path = join(e.parentPath, e.name);
            return [`${at}${path.slice(dir.length)}`, new Uint8Array(readFileSync(path))];
        });
}

function latex(budget?: number, over: readonly [string, Uint8Array][] = [], texliveYear?: string): Latex {
    if (engine === null || biber === null) throw new Error('no engine');
    const mount = { at: AT, dir: TL };
    const place = new Map([[PROGRAM, new Uint8Array(0)], ...over]);
    const { format } = keptFormat(
        engine,
        new Uint8Array(readFileSync(engine === null ? '' : enginePath())),
        new DiskTree(place, mount),
        PROGRAM,
        TIME,
        join(tmpdir(), 'tex-engine-biber-fmt'),
    );
    return new Latex({
        engine,
        bibtex: null,
        biber,
        tree: new DiskTree(new Map([...place, [FORMAT, format]]), mount),
        program: PROGRAM,
        format: FORMAT,
        time: TIME,
        zone: 0,
        ...(budget === undefined ? {} : { budget }),
        ...(texliveYear === undefined ? {} : { texliveYear }),
    });
}

function enginePath(): string {
    return process.env['PDFTEX_WASM'] || new URL(import.meta.resolve('@yukibana/pdftex-wasm/pdftex.wasm')).pathname;
}

interface Settled {
    readonly result: LatexResult;
    /** Milliseconds to the first pass that finished, and to the last. */
    readonly first: number;
    readonly all: number;
    readonly passes: number;
}

function settle(l: Latex, sources: Project): Settled {
    const t0 = performance.now();
    l.set(sources, 'main.tex');
    let first = 0;
    while (l.working) if (l.work(Infinity) && first === 0) first = performance.now() - t0;
    const result = l.result;
    if (result === null) throw new Error('no pass finished');
    return { result, first, all: performance.now() - t0, passes: result.pass };
}

/** A thesis-like document: `paragraphs` paragraphs, the i-th citing `cites[i]` (when there is one). */
function thesis(style: string, bib: string, cites: readonly string[], paragraphs: number, extra = ''): string {
    const body: string[] = [];
    for (let i = 0; i < paragraphs; i++) {
        if (i % 25 === 0) body.push(`\\section{Part ${i / 25 + 1}}`);
        const c = cites[i];
        body.push(
            `Paragraph ${i} of the text, with words that the reader reads${c === undefined ? '' : ` as \\textcite{${c}} says`}.${i === Math.floor(paragraphs / 2) ? extra : ''}\n`,
        );
    }
    return `\\documentclass{article}
\\usepackage[T1]{fontenc}
\\usepackage[english]{babel}
\\usepackage{csquotes}
\\usepackage[style=${style}]{biblatex}
\\addbibresource{${bib}}
\\begin{document}
${body.join('\n')}
\\printbibliography
\\end{document}
`;
}

/** The keys of a .bib file's entries, in order. */
function keys(bib: string): string[] {
    return [...bib.matchAll(/^@(\w+)\s*\{\s*([^,\s]+)\s*,/gm)].filter(m => m[1]?.toLowerCase() !== 'string').map(m => m[2] ?? '');
}

const SMALL_BIB = `@book{knuth, author = {Donald E. Knuth}, title = {The {\\TeX}book}, publisher = {Addison-Wesley}, year = 1984}
@article{lamport, author = {Leslie Lamport}, title = {A Document Preparation System}, journal = {Software}, year = 1986}
@book{goossens, author = {Michel Goossens and Frank Mittelbach and Alexander Samarin}, title = {The {\\LaTeX} Companion}, publisher = {Addison-Wesley}, year = 1994}
@book{new, author = {Ann Other}, title = {A Newly Cited Book}, publisher = {P}, year = 2020}
`;

interface Case {
    readonly name: string;
    readonly bib: string;
    readonly file: string;
    readonly cited: readonly string[];
    readonly added: string;
    readonly paragraphs: number;
}

function cases(): Case[] {
    const out: Case[] = [{ name: '3 entries', bib: SMALL_BIB, file: 'refs.bib', cited: ['knuth', 'lamport', 'goossens'], added: 'new', paragraphs: 12 }];
    for (const [name, file, bench] of [
        ['100 entries', 'db100.bib', false],
        ['1,020 entries', 'db1020.bib', true],
    ] as const) {
        if (bench && !BENCH) continue;
        if (!existsSync(join(PERF, file))) continue;
        const bib = readFileSync(join(PERF, file), 'utf8');
        const all = keys(bib).filter(k => !/^(set|stdmodel|xd|xdata)/.test(k));
        out.push({ name, bib, file, cited: all.slice(0, -1), added: all.at(-1) ?? '', paragraphs: all.length });
    }
    return out;
}

const project = (files: Readonly<Record<string, string>>): Project => new Map(Object.entries(files).map(([p, t]) => [p, encoder.encode(t)]));

describe.runIf(engine !== null && biber !== null && HAVE_TL)('a biblatex document built with biber', { timeout: BENCH ? 1_800_000 : 10 * ENGINE_TIMEOUT }, () => {
    it('gets its bibliography from biber, and runs biber again only when what it reads changed', () => {
        const l = latex();
        const sources = project({ 'main.tex': thesis('numeric', 'refs.bib', ['knuth', 'lamport', 'goossens'], 6), 'refs.bib': SMALL_BIB });
        const built = settle(l, sources);
        expect(built.result.ok).toBe(true);
        expect(built.result.biberUnsupported).toBeNull();
        expect(built.result.biberLog).toContain('biber-rs');
        expect(built.result.biberMs).toBeGreaterThan(0);
        expect(built.result.pdf).not.toBeNull();
        // Words typed: the control file stays the same, so biber does not run.
        const typed = settle(l, new Map([...sources, ['main.tex', encoder.encode(thesis('numeric', 'refs.bib', ['knuth', 'lamport', 'goossens'], 6, ' More words.'))]]));
        expect(typed.result.biberMs).toBe(0);
        // A citation of a key cited already: the control file changes, but not its key.
        const again = settle(l, new Map([...sources, ['main.tex', encoder.encode(thesis('numeric', 'refs.bib', ['knuth', 'lamport', 'goossens'], 6, ' See \\cite{knuth}.'))]]));
        expect(again.result.biberMs).toBe(0);
    });

    it('reads no .bbl after a pass that stopped while it wrote the control file, as biber deletes it', () => {
        const l = latex();
        const tex = thesis('numeric', 'refs.bib', ['knuth', 'lamport', 'goossens'], 6).replace('\\printbibliography', '\\input{missing-file}\n\\printbibliography');
        // The project brings a .bbl made before; a run of biber on the broken control file deletes it.
        const stale = '% stale\n';
        const r = settle(l, project({ 'main.tex': tex, 'refs.bib': SMALL_BIB, 'main.bbl': stale })).result;
        expect(r.biberLog).toContain('ERROR - main.bcf is malformed, last biblatex run probably failed. Deleted main.bbl');
        expect(r.log).toContain('No file main.bbl.');
    });

    for (const c of cases()) {
        it(`is, after each kind of edit, what a build from nothing makes (${c.name})`, () => {
            const l = latex();
            const tex = (extra: string, cited: readonly string[] = c.cited): string => thesis('authoryear', c.file, cited, c.paragraphs, extra);
            const base = project({ 'main.tex': tex(''), [c.file]: c.bib });
            const cold = settle(l, base);
            expect(cold.result.ok).toBe(true);
            const steps: [kind: string, sources: Project][] = [
                ['(a) typing', new Map([...base, ['main.tex', encoder.encode(tex(' And a few more words.'))]])],
                ['(b) new citation', new Map([...base, ['main.tex', encoder.encode(tex(` And \\cite{${c.added}}.`))]])],
                [
                    '(c) entry edited',
                    new Map([...base, ['main.tex', encoder.encode(tex(` And \\cite{${c.added}}.`))], [c.file, encoder.encode(editEntry(c.bib, c.cited[0] ?? ''))]]),
                ],
            ];
            const times: string[] = [`${c.name}: cold ${ms(cold.all)} (${cold.passes} passes, biber ${ms(cold.result.biberMs)})`];
            for (const [kind, sources] of steps) {
                const warm = settle(l, sources);
                const fresh = settle(latex(64 << 20), sources);
                expect(warm.result.ok, kind).toBe(true);
                expect(warm.result.pdf, kind).toEqual(fresh.result.pdf);
                if (kind.startsWith('(a)')) expect(warm.result.biberMs).toBe(0);
                else expect(warm.result.biberMs).toBeGreaterThan(0);
                times.push(
                    `  ${kind}: first page ${ms(warm.first)}, settled ${ms(warm.all)} (${warm.passes} passes, biber ${ms(warm.result.biberMs)}); from nothing ${ms(fresh.all)}`,
                );
            }
            if (BENCH) process.stderr.write(`${times.join('\n')}\n`);
        });
    }
});

describe.runIf(engine !== null && biber !== null && HAVE_TL && HAVE_2025)('a biblatex document of an older TeX Live', { timeout: 10 * ENGINE_TIMEOUT }, () => {
    const biblatex2025 = (): [string, Uint8Array][] => filesUnder(BIBLATEX_2025, `${AT}/texmf-dist/tex/latex/biblatex`);
    const sources = (): Project => project({ 'main.tex': thesis('authoryear', 'refs.bib', ['knuth', 'lamport', 'goossens'], 6), 'refs.bib': SMALL_BIB });

    it("gets the bibliography of its installation's year's biber", () => {
        const built = settle(latex(undefined, biblatex2025()), sources());
        expect(built.result.ok).toBe(true);
        expect(built.result.biberUnsupported).toBeNull();
        expect(built.result.biberLog).toContain('This is Biber 2.21 (biber-rs)');
    });

    it('gets the biber of the year it is told', () => {
        const built = settle(latex(undefined, biblatex2025(), '2026'), sources());
        expect(built.result.biberLog).toContain('This is Biber 2.24 (biber-rs)');
        const none = settle(latex(undefined, biblatex2025(), '2019'), sources());
        expect(none.result.biberUnsupported).toBe('TeX Live 2019');
    });
});

function ms(n: number): string {
    return `${Math.round(n)} ms`;
}

/** `bib` with the title of the entry `key` changed. */
function editEntry(bib: string, key: string): string {
    const at = bib.indexOf(`{${key},`);
    const title = bib.indexOf('title', at);
    const brace = bib.indexOf('{', title);
    return `${bib.slice(0, brace + 1)}Edited: ${bib.slice(brace + 1)}`;
}
