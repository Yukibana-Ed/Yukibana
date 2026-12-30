/** A LaTeX document kept built while its sources are edited: passes of pdfLaTeX, LuaLaTeX or XeLaTeX that go on from
 *  snapshots, BibTeX when the document asks for it, and passes again until nothing a pass reads has changed. */
import { Biber, biblatexVersion, controlFacts, controlKey, texLiveYear, unsupported, type BiberRun, type ControlFacts } from '@yukibana/papers-biber';
import { absolute, type Project, type Tree } from './files.ts';
import { Machine } from './memory.ts';
import { Run, type JobSettings } from './run.ts';
import { Session } from './session.ts';

/** The LaTeX a document is built with, named as its command is: pdfTeX's, LuaHBTeX's or XeTeX's. */
export type Flavor = 'pdflatex' | 'lualatex' | 'xelatex';

export interface LatexSettings {
    /** Default 'pdflatex'. */
    readonly flavor?: Flavor;
    /** The engine of `flavor` (pdfTeX of the pdftex-wasm package, LuaHBTeX of the luatex-wasm package, XeTeX of the
     *  xetex-wasm package) and, to make bibliographies, BibTeX (bibtex8 of the pdftex-wasm package): the modules,
     *  compiled. */
    readonly engine: WebAssembly.Module;
    readonly bibtex: WebAssembly.Module | null;
    /** biber (biber.wasm of the `@yukibana/papers-biber` package), compiled, for documents whose biblatex asks for
     *  it by writing a control file (.bcf). Without it, those documents get no bibliography. */
    readonly biber?: WebAssembly.Module | null;
    /** The directories of `tree` (absolute) in which biber finds, by name and in any of their subdirectories, a data
     *  source the project does not have, as kpathsea finds .bib files (biblatex-examples.bib). Default: the
     *  installation's `texmf-dist/bibtex/bib`, two directories above `program`. */
    readonly bibDirectories?: readonly string[];
    /** The TeX Live year of the installation in `tree` (`2024`): biblatex documents get the bibliography that year's
     *  biber makes, which refuses a control file of another format as that biber does. Default: the year of the
     *  installation's biblatex (its `texmf-dist/tex/latex/biblatex/biblatex.sty`, two directories above `program`),
     *  else the year of the biblatex that wrote the control file. */
    readonly texliveYear?: string;
    /** For XeLaTeX, which writes XDV: xdvipdfmx of the xetex-wasm package, compiled, which makes the PDF of it, as the
     *  `xelatex` command has it made. Required for XeLaTeX. */
    readonly xdvipdfmx?: WebAssembly.Module;
    /** For XeLaTeX: the path, in `tree`, of the index of the installation's fonts that XeTeX finds fonts by name in
     *  (see the xetex-wasm package). Without one, fonts are found by file name only. */
    readonly fontIndex?: string;
    readonly tree: Tree;
    /** The path, in `tree`, that kpathsea takes the program to be at: its configuration is looked for from there. */
    readonly program: string;
    /** The path of the LaTeX format in `tree`, made by this engine. */
    readonly format: string;
    /** What LuaLaTeX starts with in its cache, by path in the cache: what an installation keeps there for every
     *  document (luaotfload's database of font names, at `luatex-cache/generic/names/`: without one the first pass
     *  reads every font of the installation to make it), luaotfload's configuration (`config/luaotfload/luaotfload.conf`:
     *  for an installation whose fonts are fetched, one that keeps luaotfload from reading every font again when a name
     *  is not in that database), and what earlier documents left there (`Latex.cache` then). */
    readonly cache?: Project;
    /** The time the document is told it is, in seconds since 1970, and how far its local time is ahead of UTC, in
     *  seconds. */
    readonly time: number;
    readonly zone: number;
    /** Milliseconds of engine time between snapshots. Default 30. */
    readonly snapshotEvery?: number;
    /** Bytes the snapshots may hold. Default 256 MiB. */
    readonly budget?: number;
    /** Passes at most for one state of the sources. Default 5. */
    readonly maxPasses?: number;
    readonly now?: () => number;
}

/** What the latest finished pass made. */
export interface LatexResult {
    /** The pass ended without an error and wrote a PDF. */
    readonly ok: boolean;
    readonly pdf: Uint8Array | null;
    /** The SyncTeX of `pdf`, as text. */
    readonly synctex: Uint8Array | null;
    readonly log: string;
    /** What the engine printed: all there is to go by when it could not start the job. */
    readonly terminal: string;
    /** BibTeX's log, when BibTeX ran for these sources. */
    readonly bibtexLog: string | null;
    /** biber's log (.blg), when biber ran for these or earlier sources of the document. */
    readonly biberLog: string | null;
    /** Milliseconds biber took for these sources: 0 when what it reads had not changed. */
    readonly biberMs: number;
    /** Why the bibliography is not the one the document's biblatex asks for, as a short phrase: the biber of
     *  `biber` is not paired with the biblatex that wrote the control file, or the control file asks for what it does
     *  not read (see `unsupported` of `@yukibana/papers-biber`), or it stopped. Null otherwise. A caller that needs the
     *  bibliography builds the document another way. */
    readonly biberUnsupported: string | null;
    /** Which pass of the current sources this is, from 1. */
    readonly pass: number;
    /** The pass is still running, and `pdf` is its pages so far, ended where the pass stands as `Run.preview` ends
     *  them: the first `pages` pages of the pass's own PDF to come (see `Latex.watch`). The pages after them are not
     *  in it. False for a pass that finished. */
    readonly partial: boolean;
    /** The pages in `pdf`. */
    readonly pages: number;
    /** Results are numbered from 1, in the order they are made, for the document of a `Latex`. */
    readonly serial: number;
    /** The first `same` pages of `pdf` are those of the result before this one (`serial` one less), page for page: the
     *  pass made them in the same state as the pass of that result did, so they look alike (their links may lead
     *  elsewhere: to a page that moved). A reader that shows that result need not draw them again. 0 for XeLaTeX. */
    readonly same: number;
    /** The engine did not run for this pass: every file the latest pass that finished had read was as it was, so this
     *  pass would have been that one again, byte for byte (`Run.repeats`), and its outputs are that pass's. */
    readonly repeated: boolean;
    /** No further pass would change anything: this is the document. */
    readonly settled: boolean;
    /** Milliseconds of work since the sources were set. */
    readonly ms: number;
}

/** Where the project is in the engine's file system. */
const ROOT = '/project';
/** The directory of the project where LuaLaTeX keeps what it works out once (how each font it used is made up, which
 *  file has the font of a name): its files are generated like an .aux, but are good for every document. It is the
 *  installation's tree of a user's own generated files (TEXMFVAR), the one place outside the document's directory
 *  where LuaTeX lets its Lua libraries make directories. */
const CACHE_DIR = '.texmf-var';
const CACHE = `${ROOT}/${CACHE_DIR}`;
/** Outputs that no later pass reads. */
const FINAL = /\.(pdf|xdv|log|synctex|blg)$/;

const decoder = new TextDecoder();
const latin1 = new TextDecoder('latin1');

function sameBytes(a: Uint8Array | undefined, b: Uint8Array): boolean {
    if (a === undefined || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

/** What the engine of a flavor is told beyond its command line. LuaTeX's Lua libraries look for the program's
 *  directory on PATH, and keep their cache where TEXMFCACHE says; XeTeX finds fonts by name in FONTCONFIG_INDEX. */
function environment(flavor: Flavor, program: string, fontIndex?: string): Record<string, string> {
    if (flavor === 'lualatex') return { PATH: program.slice(0, program.lastIndexOf('/')) || '/', TEXMFVAR: CACHE, TEXMFCACHE: CACHE, XDG_CONFIG_HOME: `${CACHE}/config` };
    if (flavor === 'xelatex' && fontIndex !== undefined) return { FONTCONFIG_INDEX: fontIndex };
    return {};
}

/** The command line of a format's dump, after the program, as the installation's `fmtutil.cnf` has it. */
const DUMP: Readonly<Record<Flavor, readonly string[]>> = {
    pdflatex: ['-ini', '-jobname=pdflatex', '-progname=pdflatex', '-translate-file=cp227.tcx', '*pdflatex.ini'],
    lualatex: ['-ini', '-jobname=lualatex', '-progname=lualatex', 'lualatex.ini'],
    xelatex: ['-ini', '-jobname=xelatex', '-progname=xelatex', '-etex', 'xelatex.ini'],
};

/** The LaTeX format of `flavor` (default pdfLaTeX) of the TeX Live in `tree`, dumped by `engine` as the installation's
 *  own `fmtutil` has it dumped (XeTeX told to write no PDF, which it would have xdvipdfmx make). `program` is the path, in `tree`, that kpathsea takes the program to be at. Throws,
 *  with what the engine printed, when no format was made. A format is only good for the engine that made it. */
export function dumpFormat(engine: WebAssembly.Module, tree: Tree, program: string, time: number, flavor: Flavor = 'pdflatex'): Uint8Array {
    const cwd = '/format';
    const job: JobSettings = {
        tree,
        root: cwd,
        cwd,
        args: [program, ...DUMP[flavor], ...(flavor === 'xelatex' ? ['-no-pdf'] : [])],
        env: environment(flavor, program),
        time,
        zone: 0,
    };
    const run = new Run({ machine: new Machine(engine), job, project: new Map() });
    run.go();
    const out = run.outputs();
    const format = out.get(`${cwd}/${flavor}.fmt`);
    if (run.exitCode !== 0 || format === undefined)
        throw new Error(
            `no format was made:\n${(decoder.decode(out.get('<stdout>')) + decoder.decode(out.get('<stderr>')) + decoder.decode(out.get(`${cwd}/${flavor}.log`))).slice(-4000)}`,
        );
    return format.slice();
}

export class Latex {
    readonly #settings: LatexSettings;
    readonly #now: () => number;
    #root = '';
    #session: Session | null = null;
    /** For XeLaTeX: xdvipdfmx's runs, which go on from where it has read its configuration and font maps. */
    #xdvipdfmx: Session | null = null;
    #sources: Project = new Map();
    /** What passes and BibTeX wrote for later passes to read (.aux, .toc, .bbl, ...), by project path. */
    #generated = new Map<string, Uint8Array>();
    /** For each generated file that was written over a source of the same path: that source, as it was then. */
    #over = new Map<string, Uint8Array>();
    /** For each source that a program deleted (biber, the .bbl of a malformed control file) and nothing wrote since:
     *  that source, as it was then. Passes do not read it until it changes. */
    #removed = new Map<string, Uint8Array>();
    /** The latest BibTeX run. */
    #bibtex: Run | null = null;
    #bibtexLog: string | null = null;
    /** biber's session for the document, and what its last run read: the control file's key (`controlKey`), the TeX
     *  Live year it ran as and each data source's bytes, by the name the control file gives it (null: not found). */
    #biber: Biber | null = null;
    #biberRead: { readonly key: string; readonly year: string; readonly files: ReadonlyMap<string, Uint8Array | null> } | null = null;
    /** The TeX Live year of the installation's biblatex, once looked for (null: it has none of a known year). */
    #installationYear: string | null | undefined;
    /** The files given to the session, by name. */
    #biberGiven = new Map<string, Uint8Array>();
    #biberLog: string | null = null;
    #biberMs = 0;
    #biberUnsupported: string | null = null;
    /** Where in the tree each data source name was found, or null. */
    readonly #inTree = new Map<string, string | null>();
    #pass = 0;
    /** The page the reader looks at (see `watch`), and, for the current pass, the pages it took over from the snapshot
     *  it went on from and whether it is to give its pages so far once that page is out. */
    #view: number | null = null;
    #resumed = 0;
    #early = false;
    /** The latest pass that finished, and whether the current pass would be that pass again (`Run.repeats`), so that
     *  it need not run: its outputs are that pass's. */
    #last: Run | null = null;
    #repeat = false;
    #working = false;
    #ms = 0;
    #result: LatexResult | null = null;
    /** The run of the latest result, and where it stood then. */
    #resultOf: { readonly run: Run; readonly cpu: number } | null = null;

    /** Precondition: `settings.xdvipdfmx` is given when the flavor is XeLaTeX. */
    constructor(settings: LatexSettings) {
        if (settings.flavor === 'xelatex' && settings.xdvipdfmx === undefined) throw new Error('XeLaTeX needs xdvipdfmx');
        this.#settings = settings;
        this.#generated = new Map([...(settings.cache ?? [])].map(([rel, bytes]) => [`${CACHE_DIR}/${rel}`, bytes]));
        this.#now = settings.now ?? ((): number => performance.now());
    }

    /** The latest finished pass of the current or an earlier state of the sources; null before the first. */
    get result(): LatexResult | null {
        return this.#result;
    }

    /** Whether `work` has something to do. */
    get working(): boolean {
        return this.#working;
    }

    /** The cache now, by path in the cache: what it started with and what the passes so far wrote there. Another
     *  `Latex` of the same engine and installation may be given it to start from. A file that did not change keeps its
     *  array. Empty for pdfLaTeX, which keeps none. */
    get cache(): Project {
        const cache = new Map<string, Uint8Array>();
        for (const [rel, bytes] of this.#generated) if (rel.startsWith(`${CACHE_DIR}/`)) cache.set(rel.slice(CACHE_DIR.length + 1), bytes);
        return cache;
    }

    /** Bytes the snapshots hold. */
    get held(): number {
        return this.#session?.held ?? 0;
    }

    /** Sets the sources: the project's files by path, and `root`, the path of the document's main file among them.
     *  What was generated for the earlier sources is kept: the new sources mostly write the same. */
    set(sources: Project, root: string): void {
        if (root !== this.#root) {
            // Another document: another job, with nothing to go on from.
            const slash = root.lastIndexOf('/');
            const name = root.slice(slash + 1);
            const flavor = this.#settings.flavor ?? 'pdflatex';
            const job: JobSettings = {
                tree: this.#settings.tree,
                root: ROOT,
                cwd: slash < 0 ? ROOT : `${ROOT}/${root.slice(0, slash)}`,
                args: [
                    this.#settings.program,
                    `-fmt=${this.#settings.format}`,
                    `-progname=${flavor}`,
                    '-interaction=nonstopmode',
                    '-synctex=-1',
                    '-no-shell-escape',
                    ...(flavor === 'xelatex' ? ['-no-pdf'] : []),
                    name,
                ],
                env: environment(flavor, this.#settings.program, this.#settings.fontIndex),
                time: this.#settings.time,
                zone: this.#settings.zone,
            };
            this.#session = new Session({
                module: this.#settings.engine,
                job,
                ...(this.#settings.snapshotEvery === undefined ? {} : { snapshotEvery: this.#settings.snapshotEvery }),
                ...(this.#settings.budget === undefined ? {} : { budget: this.#settings.budget }),
                ...(this.#settings.now === undefined ? {} : { now: this.#settings.now }),
            });
            const xdvipdfmx = this.#settings.xdvipdfmx;
            const stem = name.replace(/\.tex$/, '');
            this.#xdvipdfmx =
                flavor === 'xelatex' && xdvipdfmx !== undefined
                    ? new Session({
                          module: xdvipdfmx,
                          job: { ...job, args: [this.#settings.program.replace(/[^/]*$/, 'xdvipdfmx'), '-q', '-E', '-o', `${stem}.pdf`, `${stem}.xdv`], env: {} },
                          // A snapshot at its one pause, after its configuration.
                          snapshotEvery: 0,
                          ...(this.#settings.now === undefined ? {} : { now: this.#settings.now }),
                      })
                    : null;
            this.#root = root;
            this.#last = null;
            this.#resultOf = null;
            // The cache is good for every document.
            this.#generated = new Map([...this.#generated].filter(([rel]) => rel.startsWith(`${CACHE_DIR}/`)));
            this.#over = new Map();
            this.#removed = new Map();
            this.#bibtex = null;
            this.#bibtexLog = null;
            this.#biber?.close();
            this.#biber = null;
            this.#biberRead = null;
            this.#biberGiven = new Map();
            this.#biberLog = null;
            this.#biberUnsupported = null;
        }
        this.#sources = sources;
        this.#pass = 0;
        this.#ms = 0;
        this.#biberMs = 0;
        this.#working = true;
        this.#next();
    }

    /** The page the reader looks at, from 1; null (the default) for none. While it is not null, a pass that goes on
     *  from a snapshot with fewer pages than `page`, or with `page` pages or more and so not before the first page that
     *  may differ, gives its pages so far as a result of its own (`partial`) once it has shipped out that page (`page`,
     *  or the first page it makes itself), before it ends: a reader sees the page that changed without waiting for the
     *  rest of the document. Takes effect from the next pass. For pdfLaTeX and LuaLaTeX; XeLaTeX passes give none. */
    watch(page: number | null): void {
        this.#view = page;
    }

    /** Sets up the next pass on the current project: none to run when the latest pass that finished would be run again
     *  exactly; else a run from the furthest snapshot that fits. */
    #next(): void {
        const session = this.#session;
        if (session === null) return;
        const project = this.#project();
        this.#repeat = this.#last !== null && this.#last.repeats(project);
        this.#early = false;
        if (this.#repeat) return;
        this.#resumed = session.edit(project).pages;
        this.#early = this.#view !== null && this.#xdvipdfmx === null;
    }

    /** Works until the clock passes `deadline` or nothing is left to do. Returns true when a pass finished, or gave
     *  its pages so far (`watch`), so that `result` is new. */
    work(deadline: number): boolean {
        const session = this.#session;
        if (session === null || !this.#working) return false;
        const t0 = this.#now();
        try {
            let run: Run;
            const repeated = this.#repeat;
            if (repeated) {
                // Every file the latest pass read is as it was: this pass would be that pass again, byte for byte.
                run = this.#last ?? session.run;
                this.#repeat = false;
            } else {
                const view = this.#view;
                const until = this.#early && view !== null ? Math.max(view, this.#resumed + 1) : undefined;
                const stop = session.advance(until === undefined ? { deadline } : { deadline, untilPage: until });
                if (stop === 'held') {
                    this.#early = false;
                    if (this.#partial(session.run, t0)) return true;
                    return false;
                }
                if (stop !== 'done') return false;
                run = session.run;
            }
            this.#pass++;
            this.#last = run;
            const out = run.outputs();
            const base = `${run.job.cwd}/${this.#name()}`;
            const next = this.#collect(out);
            const changedBibliography = this.#bibliography(next);
            // A pass on what is generated now would be this pass again exactly when it would be told the same things.
            const settled = !changedBibliography && run.repeats(this.#merge(next));
            this.#generated = next;
            const again = !settled && this.#pass < (this.#settings.maxPasses ?? 5);
            this.#working = again;
            const driver = this.#driver(out, next);
            const pdf = driver === null ? (out.get(`${base}.pdf`)?.slice() ?? null) : driver.pdf;
            const same = this.#same(run, run.pages.length, driver === null);
            this.#result = {
                ok: run.exitCode === 0 && pdf !== null && (driver === null || driver.ok),
                pdf,
                synctex: out.get(`${base}.synctex`)?.slice() ?? null,
                log: decoder.decode(out.get(`${base}.log`)),
                terminal: decoder.decode(out.get('<stdout>')) + decoder.decode(out.get('<stderr>')) + (driver?.terminal ?? ''),
                bibtexLog: this.#bibtexLog,
                biberLog: this.#biberLog,
                biberMs: this.#biberMs,
                biberUnsupported: this.#biberUnsupported,
                pass: this.#pass,
                partial: false,
                pages: run.pages.length,
                serial: (this.#result?.serial ?? 0) + 1,
                same,
                repeated,
                settled: !again,
                ms: this.#ms + (this.#now() - t0),
            };
            if (again) this.#next();
            return true;
        } finally {
            this.#ms += this.#now() - t0;
        }
    }

    /** Makes `result` the pages so far of `run`, which paused once a page was out (`watch`), ended where it stands.
     *  Returns false, with `result` as it was, when the engine cannot end a run early. */
    #partial(run: Run, t0: number): boolean {
        if (this.#session?.machine.exports.inc_finish === undefined) return false;
        const out = run.preview();
        const base = `${run.job.cwd}/${this.#name()}`;
        const pdf = out.get(`${base}.pdf`)?.slice() ?? null;
        const same = this.#same(run, run.pages.length, true);
        this.#result = {
            ok: pdf !== null,
            pdf,
            synctex: out.get(`${base}.synctex`)?.slice() ?? null,
            log: decoder.decode(out.get(`${base}.log`)),
            terminal: decoder.decode(out.get('<stdout>')) + decoder.decode(out.get('<stderr>')),
            bibtexLog: this.#bibtexLog,
            biberLog: this.#biberLog,
            biberMs: this.#biberMs,
            biberUnsupported: this.#biberUnsupported,
            pass: this.#pass + 1,
            partial: true,
            pages: run.pages.length,
            serial: (this.#result?.serial ?? 0) + 1,
            same,
            repeated: false,
            settled: false,
            ms: this.#ms + (this.#now() - t0),
        };
        return true;
    }

    /** How many of its first `pages` pages a result of `run`, where it stands, has the same as the latest result (see
     *  `LatexResult.same`), and notes that result as the latest; 0 unless `alike` (the PDF is the engine's own). */
    #same(run: Run, pages: number, alike: boolean): number {
        const before = this.#resultOf;
        const pagesBefore = this.#result?.pages ?? 0;
        this.#resultOf = { run, cpu: run.cpu };
        if (!alike || before === null) return 0;
        return Math.min(pages, pagesBefore, Run.samePages(run, run.cpu, before.run, before.cpu));
    }

    /** For XeLaTeX, the PDF that xdvipdfmx makes of the XDV file of a pass, with XeTeX's own command for it, whose
     *  outputs are `out`, reading the files the pass could (`generated` over the sources: the images the document
     *  includes); null for the other flavors. */
    #driver(
        out: ReadonlyMap<string, Uint8Array>,
        generated: ReadonlyMap<string, Uint8Array>,
    ): { readonly ok: boolean; readonly pdf: Uint8Array | null; readonly terminal: string } | null {
        const driver = this.#xdvipdfmx;
        if (driver === null) return null;
        const cwd = driver.job.cwd;
        const name = this.#name();
        const xdv = out.get(`${cwd}/${name}.xdv`);
        if (xdv === undefined) return { ok: false, pdf: null, terminal: '' };
        const dir = cwd === ROOT ? '' : `${cwd.slice(ROOT.length + 1)}/`;
        driver.edit(new Map([...this.#merge(generated), [`${dir}${name}.xdv`, xdv]]));
        driver.advance();
        const run = driver.run;
        const made = run.outputs();
        return {
            ok: run.exitCode === 0,
            pdf: made.get(`${cwd}/${name}.pdf`)?.slice() ?? null,
            terminal: decoder.decode(made.get('<stdout>')) + decoder.decode(made.get('<stderr>')),
        };
    }

    /** The main file's name without its directory and `.tex`: the name of the job. */
    #name(): string {
        return this.#root.slice(this.#root.lastIndexOf('/') + 1).replace(/\.tex$/, '');
    }

    /** The files a pass reads: the sources, and what was generated. As in a directory that programs write into, a
     *  generated file takes the place of a source of the same path (an .aux the project brings) until that source
     *  changes. */
    #merge(generated: ReadonlyMap<string, Uint8Array>): Project {
        const project = new Map(this.#sources);
        for (const [rel, bytes] of generated) {
            const source = this.#sources.get(rel);
            if (source === undefined || sameBytes(this.#over.get(rel), source)) project.set(rel, bytes);
        }
        for (const [rel, source] of this.#removed) if (!generated.has(rel) && sameBytes(this.#sources.get(rel), source)) project.delete(rel);
        return project;
    }

    #project(): Project {
        return this.#merge(this.#generated);
    }

    /** Notes that the generated file `rel` was written now, over the source of that path if there is one. */
    #wrote(rel: string): void {
        this.#removed.delete(rel);
        const source = this.#sources.get(rel);
        if (source === undefined) this.#over.delete(rel);
        else this.#over.set(rel, source);
    }

    /** What a pass wrote for later passes, by project path. A file with the bytes it had keeps its array, so that a
     *  snapshot that read it still fits. */
    #collect(out: ReadonlyMap<string, Uint8Array>): Map<string, Uint8Array> {
        const next = new Map<string, Uint8Array>();
        for (const [path, bytes] of out) {
            if (!path.startsWith(`${ROOT}/`) || FINAL.test(path)) continue;
            const rel = path.slice(ROOT.length + 1);
            const old = this.#generated.get(rel);
            next.set(rel, sameBytes(old, bytes) ? (old ?? bytes) : bytes.slice());
            this.#wrote(rel);
        }
        // The bibliography is BibTeX's, not a pass's: it stays until BibTeX runs again. And what is in the cache stays
        // until a pass writes it anew.
        for (const [rel, bytes] of this.#generated) if ((rel.endsWith('.bbl') || rel.startsWith(`${CACHE_DIR}/`)) && !next.has(rel)) next.set(rel, bytes);
        return next;
    }

    /** Runs BibTeX when the document asks for a bibliography and what BibTeX reads has changed since it last ran, and
     *  settles which .bbl the next pass reads: BibTeX's, or the one the project brings when BibTeX could not open a
     *  database (a project that brings its bibliography made, without what it was made from). Returns whether that
     *  .bbl changed. */
    #bibliography(generated: Map<string, Uint8Array>): boolean {
        const module = this.#settings.bibtex;
        const session = this.#session;
        if (session === null) return false;
        const dir = session.job.cwd === ROOT ? '' : `${session.job.cwd.slice(ROOT.length + 1)}/`;
        const name = this.#name();
        const aux = generated.get(`${dir}${name}.aux`);
        const bbl = `${dir}${name}.bbl`;
        if (aux === undefined || !/\\bibdata\{/.test(decoder.decode(aux))) {
            const bcf = generated.get(`${dir}${name}.bcf`);
            return bcf !== undefined && this.#biblatex(generated, dir, bcf);
        }
        if (module === null) return false;
        const project = this.#merge(generated);
        if (this.#bibtex?.repeats(project) === true) return false;
        const job: JobSettings = {
            tree: this.#settings.tree,
            root: ROOT,
            cwd: session.job.cwd,
            args: [this.#settings.program.replace(/[^/]*$/, 'bibtex8'), name],
            env: {},
            time: this.#settings.time,
            zone: this.#settings.zone,
        };
        const run = new Run({ machine: new Machine(module), job, project });
        run.go();
        this.#bibtex = run;
        const out = run.outputs();
        const log = decoder.decode(out.get(`${session.job.cwd}/${name}.blg`));
        this.#bibtexLog = log;
        const before = project.get(bbl);
        const made = out.get(`${session.job.cwd}/${name}.bbl`);
        if (made === undefined || (this.#sources.has(bbl) && log.includes("I couldn't open database file"))) {
            generated.delete(bbl);
        } else {
            const old = generated.get(bbl);
            generated.set(bbl, sameBytes(old, made) ? (old ?? made) : made.slice());
            this.#wrote(bbl);
        }
        const after = this.#merge(generated).get(bbl);
        return !(before === after || (before !== undefined && after !== undefined && sameBytes(before, after)));
    }

    /** Runs biber, for the control file `bcf` that the pass wrote (in the directory `dir` of the project, '' or ending
     *  in `/`), when what biber reads changed since it last ran: the control file, but for what `controlKey` leaves out,
     *  or one of its data sources (found in the project, from `dir`, else in the tree). Then settles which .bbl the next
     *  pass reads, as for BibTeX, but none at all when biber deleted it (a control file the pass stopped writing), and
     *  the one before when biber left it alone. Returns whether that .bbl changed. Nothing runs, and `biberUnsupported` says why, when
     *  the control file is one this biber cannot make the bibliography of. */
    #biblatex(generated: Map<string, Uint8Array>, dir: string, bcf: Uint8Array): boolean {
        const module = this.#settings.biber;
        if (module === undefined || module === null) {
            this.#biberUnsupported = 'no biber';
            return false;
        }
        const text = decoder.decode(bcf);
        const facts = controlFacts(text);
        const year = this.#texliveYear(facts);
        this.#biberUnsupported = unsupported(facts, year);
        if (this.#biberUnsupported !== null || year === null) return false;
        const project = this.#merge(generated);
        const files = new Map<string, Uint8Array | null>();
        for (const { name } of facts.sources) if (!files.has(name)) files.set(name, this.#dataSource(project, dir, name));
        const key = controlKey(text);
        const read = this.#biberRead;
        if (read !== null && read.key === key && read.year === year && read.files.size === files.size && [...files].every(([n, b]) => sameOrBoth(read.files.get(n), b)))
            return false;
        const t0 = this.#now();
        const name = this.#name();
        const bbl = `${dir}${name}.bbl`;
        let made: BiberRun;
        try {
            const biber = (this.#biber ??= new Biber(module));
            for (const [n, bytes] of files) {
                const given = this.#biberGiven.get(n);
                if (bytes === null) {
                    if (given !== undefined) biber.removeFile(n);
                    this.#biberGiven.delete(n);
                } else if (given !== bytes) {
                    biber.setFile(n, bytes);
                    this.#biberGiven.set(n, bytes);
                }
            }
            biber.setOption('texlive_year', year);
            biber.setFile(`${name}.bcf`, bcf);
            made = biber.run(`${name}.bcf`);
            this.#biberLog = made.blg;
        } catch (e) {
            // The module stopped: a later run starts another session.
            this.#biber = null;
            this.#biberGiven = new Map();
            this.#biberRead = null;
            this.#biberUnsupported = `biber stopped: ${e instanceof Error ? e.message : String(e)}`;
            this.#biberMs += this.#now() - t0;
            return false;
        }
        this.#biberMs += this.#now() - t0;
        this.#biberRead = { key, year, files };
        const before = project.get(bbl);
        const missing = [...files.values()].some(b => b === null);
        if (made.output === 'deleted') {
            generated.delete(bbl);
            const source = this.#sources.get(bbl);
            if (source !== undefined) this.#removed.set(bbl, source);
        } else if (made.output === 'kept') {
            // biber stopped before it opened the .bbl: the one before stays.
        } else if (made.bbl.length === 0 || (this.#sources.has(bbl) && missing)) {
            generated.delete(bbl);
        } else {
            const old = generated.get(bbl);
            generated.set(bbl, sameBytes(old, made.bbl) ? (old ?? made.bbl) : made.bbl);
            this.#wrote(bbl);
        }
        const after = this.#merge(generated).get(bbl);
        return !(before === after || (before !== undefined && after !== undefined && sameBytes(before, after)));
    }

    /** The TeX Live year whose biber makes the bibliography of a control file with the facts `facts`: `texliveYear`,
     *  else the year of the installation's biblatex, else that of the biblatex that wrote the file; null when none is
     *  known. */
    #texliveYear(facts: ControlFacts): string | null {
        if (this.#settings.texliveYear !== undefined) return this.#settings.texliveYear;
        if (this.#installationYear === undefined) {
            const installation = this.#settings.program.split('/').slice(0, -3).join('/');
            const sty = this.#settings.tree.read(`${installation}/texmf-dist/tex/latex/biblatex/biblatex.sty`);
            const version = sty === null ? null : biblatexVersion(latin1.decode(sty));
            this.#installationYear = version === null ? null : texLiveYear(version);
        }
        return this.#installationYear ?? (facts.biblatex === null ? null : texLiveYear(facts.biblatex));
    }

    /** The bytes of the data source `name` of a control file in the project's directory `dir`: the project's file of
     *  that path, else the tree's file of that name in `bibDirectories`; null when neither has one. */
    #dataSource(project: Project, dir: string, name: string): Uint8Array | null {
        const rel = absolute(`${ROOT}/${dir}`, name);
        if (rel.startsWith(`${ROOT}/`)) {
            const own = project.get(rel.slice(ROOT.length + 1));
            if (own !== undefined) return own;
        }
        const tree = this.#settings.tree;
        if (name.startsWith('/')) return tree.read(name);
        let found = this.#inTree.get(name);
        if (found === undefined) {
            const base = name.slice(name.lastIndexOf('/') + 1);
            const installation = this.#settings.program.split('/').slice(0, -3).join('/');
            const dirs = this.#settings.bibDirectories ?? [`${installation}/texmf-dist/bibtex/bib`];
            found = null;
            for (const d of dirs) {
                found = findFile(tree, d, base);
                if (found !== null) break;
            }
            this.#inTree.set(name, found);
        }
        return found === null ? null : tree.read(found);
    }
}

/** Whether two files are the same: both absent, or both there with the same bytes. */
function sameOrBoth(a: Uint8Array | null | undefined, b: Uint8Array | null): boolean {
    if (a === undefined) return false;
    if (a === null || b === null) return a === b;
    return a === b || sameBytes(a, b);
}

/** The path of the first file named `name` in the directory `dir` of `tree` or in its subdirectories, by name order,
 *  files before subdirectories; null when there is none. */
function findFile(tree: Tree, dir: string, name: string): string | null {
    if (tree.kind(dir) !== 2) return null;
    const entries = tree.list(dir);
    for (const e of entries) if (e.kind === 1 && e.name === name) return `${dir}/${name}`;
    for (const e of entries) {
        if (e.kind !== 2) continue;
        const found = findFile(tree, `${dir}/${e.name}`, name);
        if (found !== null) return found;
    }
    return null;
}
