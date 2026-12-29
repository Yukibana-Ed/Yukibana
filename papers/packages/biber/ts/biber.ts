/** biber (the Rust port in this folder, built as `biber.wasm`) as a session that keeps what it parsed between runs. */

/** What a run did to its .bbl file: wrote it (with `bbl`, empty after a fatal error), kept it as it was (biber stopped
 *  before it opened it), or deleted it (the control file is malformed: the LaTeX run that wrote it stopped early). */
export type BiberOutput = 'written' | 'kept' | 'deleted';

/** What one run made. */
export interface BiberRun {
    /** 0, or 2 after an error (as biber exits). */
    readonly exit: number;
    /** The .bbl biber writes; empty when it wrote none (after a fatal error). Meaningful only when `output` is
     *  `written`. */
    readonly bbl: Uint8Array;
    /** What happened to the .bbl file: a caller that keeps one must drop it when this is `deleted`, and keep it when
     *  this is `kept`. */
    readonly output: BiberOutput;
    /** The .blg. */
    readonly blg: string;
    /** Milliseconds the run took. */
    readonly ms: number;
}

/** The C ABI of `biber.wasm` (src/ffi.rs). */
interface Exports {
    readonly memory: WebAssembly.Memory;
    biber_alloc(n: number): number;
    biber_free(p: number, n: number): void;
    biber_session_new(): number;
    biber_session_free(s: number): void;
    biber_set_file(s: number, name: number, nameLen: number, data: number, dataLen: number): void;
    biber_remove_file(s: number, name: number, nameLen: number): void;
    biber_set_option(s: number, name: number, nameLen: number, value: number, valueLen: number): void;
    biber_run(s: number, name: number, nameLen: number): number;
    biber_bbl(s: number, len: number): number;
    biber_output_file(s: number): number;
    biber_blg(s: number, len: number): number;
}

const NAMES = [
    'biber_alloc',
    'biber_free',
    'biber_session_new',
    'biber_session_free',
    'biber_set_file',
    'biber_remove_file',
    'biber_set_option',
    'biber_run',
    'biber_bbl',
    'biber_output_file',
    'biber_blg',
] as const;

/** Whether `x` is the C ABI of biber.wasm. */
function isBiber(x: WebAssembly.Exports): x is WebAssembly.Exports & Exports {
    return x['memory'] instanceof WebAssembly.Memory && NAMES.every(name => typeof x[name] === 'function');
}

function exportsOf(instance: WebAssembly.Instance): Exports {
    const x = instance.exports;
    if (!isBiber(x)) throw new Error('not biber.wasm: it lacks the exports of src/ffi.rs');
    return x;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** One biber session over a module instance of its own: files are given to it by name (as the control file names its
 *  data sources, relative to the directory biber runs in), and each run reads the files given so far. A parsed .bib is
 *  kept between runs and parsed again only when its bytes or the options its parse depends on change; a run's output
 *  is byte for byte a fresh session's.
 *
 *  Not for concurrent use. A run that traps (a bug, or more than the module's 1 GiB) leaves the session unusable:
 *  `run` throws, and every later call too; make another. */
export class Biber {
    readonly #x: Exports;
    #session: number;
    #broken: unknown = null;

    /** Instantiates `module` (biber.wasm, compiled) at once: in a browser, call it in a worker. Throws when `module` is
     *  not biber.wasm. */
    constructor(module: WebAssembly.Module) {
        this.#x = exportsOf(new WebAssembly.Instance(module, {}));
        this.#session = this.#x.biber_session_new();
    }

    #check(): void {
        if (this.#broken !== null) throw new Error('biber stopped in an earlier run', { cause: this.#broken });
        if (this.#session === 0) throw new Error('biber was closed');
    }

    /** Calls `f` with `bytes` copied into the module's memory. */
    #with<T>(bytes: Uint8Array, f: (p: number, n: number) => T): T {
        const p = this.#x.biber_alloc(bytes.length);
        try {
            new Uint8Array(this.#x.memory.buffer, p, bytes.length).set(bytes);
            return f(p, bytes.length);
        } finally {
            this.#x.biber_free(p, bytes.length);
        }
    }

    /** Gives the file `name` the bytes `bytes`, replacing what it had. */
    setFile(name: string, bytes: Uint8Array): void {
        this.#check();
        this.#with(encoder.encode(name), (np, nl) => this.#with(bytes, (dp, dl) => this.#x.biber_set_file(this.#session, np, nl, dp, dl)));
    }

    /** Takes the file `name` away: later runs find no file of that name. Nothing happens when it was not given. */
    removeFile(name: string): void {
        this.#check();
        this.#with(encoder.encode(name), (np, nl) => this.#x.biber_remove_file(this.#session, np, nl));
    }

    /** Sets biber's option `name` (as on its command line, with `_` for `-`: `sortlocale`, `output_safechars`) to
     *  `value` ("1" for a flag) for later runs. */
    setOption(name: string, value: string): void {
        this.#check();
        this.#with(encoder.encode(name), (np, nl) => this.#with(encoder.encode(value), (vp, vl) => this.#x.biber_set_option(this.#session, np, nl, vp, vl)));
    }

    #output(f: (s: number, len: number) => number): Uint8Array {
        const lenp = this.#x.biber_alloc(4);
        try {
            const p = f(this.#session, lenp);
            const len = new DataView(this.#x.memory.buffer).getUint32(lenp, true);
            return new Uint8Array(this.#x.memory.buffer, p, len).slice();
        } finally {
            this.#x.biber_free(lenp, 4);
        }
    }

    /** Runs biber on the control file `bcf` (a file given, such as `main.bcf`), as `biber main` would in its directory,
     *  and returns what it wrote. Throws when the module traps; the session is then unusable. */
    run(bcf: string): BiberRun {
        this.#check();
        const t0 = performance.now();
        try {
            const exit = this.#with(encoder.encode(bcf), (np, nl) => this.#x.biber_run(this.#session, np, nl));
            const bbl = this.#output((s, l) => this.#x.biber_bbl(s, l));
            const blg = decoder.decode(this.#output((s, l) => this.#x.biber_blg(s, l)));
            const file = this.#x.biber_output_file(this.#session);
            const output: BiberOutput = file === 2 ? 'deleted' : file === 1 ? 'kept' : 'written';
            return { exit, bbl, output, blg, ms: performance.now() - t0 };
        } catch (e) {
            this.#broken = e;
            throw e;
        }
    }

    /** Frees the session. Later calls throw. */
    close(): void {
        if (this.#session !== 0 && this.#broken === null) this.#x.biber_session_free(this.#session);
        this.#session = 0;
    }
}
