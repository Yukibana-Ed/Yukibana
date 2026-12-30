/** One run of the engine, and the snapshots it leaves.
 *
 *  A run is a function of what the host answered it: the bytes of the files it read, what it was told about the paths
 *  it asked for, the clock. For the project's files the host records those answers as observations. A snapshot is the
 *  run's state at a pause: the module's memory, the open files with their positions, and the outputs so far. It fits
 *  any state of the project that would have answered the observations made before it in the same way, and from it a
 *  run goes on exactly as a run from the start on that project would. The tree outside the project is taken not to
 *  change, so what is read from it is not recorded. */
import { absolute, commonPrefix, projectKind, projectList, type DirEntry, type Kind, type Project, type Tree } from './files.ts';
import type { HostImports, Machine, MemoryImage } from './memory.ts';

// Error numbers of WASI, which Emscripten's C library uses.
const EBADF = 8;
const EEXIST = 20;
const EINVAL = 28;
const ENOENT = 44;
const ENOSYS = 52;
// Flags of open(2), as the C library passes them.
const O_ACCMODE = 3;
const O_TRUNC = 0o1000;
const O_APPEND = 0o2000;
/** Bytes of a `struct dirent` record as the host writes them. */
const DIRENT = 280;
/** Files whose bytes are not lines of text. Text of the project is given to the engine a line a read: any split of a
 *  file into reads is correct, and this one makes a snapshot depend on no more of a file than the engine has used. */
const BINARY = /\.(pdf|png|jpe?g|eps|ps|gif|bmp|ttf|otf|pfb|tfm|vf|jbig2|jb2|luc|gz|fmt)$/i;

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** What a run has seen of one project file. Immutable. */
interface FileSeen {
    /** The file's bytes when the run read it. */
    readonly data: Uint8Array;
    /** The run read the first `read` bytes. */
    readonly read: number;
    /** The run saw the file end after `read` bytes. */
    readonly end: boolean;
    /** The run asked for the file's length. */
    readonly length: boolean;
    /** The run read the file out of order: every byte counts. */
    readonly whole: boolean;
}

/** What a run was told about a path of the project, other than a file's bytes. */
type Observation =
    | readonly ['absent', path: string]
    | readonly ['kind', path: string, kind: Kind]
    | readonly ['stat', path: string, kind: Kind, size: number]
    | readonly ['list', path: string, entries: string];

type Descriptor =
    | { readonly kind: 'null' }
    | { readonly kind: 'in'; readonly path: string; readonly data: Uint8Array; readonly project: boolean; pos: number }
    | { readonly kind: 'out' | 'own'; readonly path: string; pos: number }
    | { readonly kind: 'dir'; readonly entries: readonly DirEntry[]; pos: number };

/** An output file: `length` bytes of `bytes`. The first `shared` bytes belong to snapshots too and are not written
 *  again in place. */
interface Output {
    bytes: Uint8Array;
    length: number;
    shared: number;
}

/** The state of a run at a pause. Immutable. */
export interface Snapshot {
    readonly run: Run;
    readonly memory: MemoryImage;
    /** Milliseconds the engine ran from the start of the job to here. */
    readonly cpu: number;
    /** Pages shipped out before here. */
    readonly pages: number;
    readonly descriptors: ReadonlyMap<number, Descriptor>;
    readonly nextDescriptor: number;
    readonly outputs: ReadonlyMap<string, { readonly bytes: Uint8Array; readonly length: number }>;
    /** The directories the run made, by path. */
    readonly made: ReadonlySet<string>;
    readonly files: ReadonlyMap<string, FileSeen>;
    /** How many of the run's observations were made before here. */
    readonly observations: number;
}

/** What every run of a job has in common. Snapshots are shared only between runs with equal settings. */
export interface JobSettings {
    readonly tree: Tree;
    /** Where the project is: an absolute, normalized path. A project's paths are relative to it. */
    readonly root: string;
    /** The directory the run starts in: `root` or a directory under it, absolute and normalized. */
    readonly cwd: string;
    /** The command line, program name first. */
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    /** The time the engine is told it is, in seconds since 1970: the same during the whole run. */
    readonly time: number;
    /** How far the local time the engine is told is ahead of UTC, in seconds. */
    readonly zone: number;
}

export interface RunOptions {
    readonly machine: Machine;
    readonly job: JobSettings;
    readonly project: Project;
    /** Milliseconds of engine time between two snapshots; Infinity for none but those at the ends of `go`. */
    readonly snapshotEvery?: number;
    /** A snapshot to go on from, of a run with the same `job`. Precondition: `fits(from, project)`. */
    readonly from?: Snapshot;
    /** The clock that engine time is measured with, in milliseconds. */
    readonly now?: () => number;
    /** Where `project` differs from the project of the run before it, by absolute path of a file: the offset of its
     *  first byte that differs (0 for a file that is new). A run takes a snapshot just before it reads the line of such
     *  an offset, and a few lines before (the next edit there, as typing makes, goes on from one of those), and while it
     *  is held back for a page (`go`'s `untilPage`) takes none but those it must for `QUIET_AFTER_CHANGE` after reading
     *  such a line (what it does then depends on the line, which the next edit there changes again). Only a matter of where
     *  the run pauses: its outputs are the same whatever is given. */
    readonly changes?: ReadonlyMap<string, number>;
}

/** Lines before the line of a change (`RunOptions.changes`) whose reading asks for a snapshot. */
const BEFORE_CHANGE = 3;
/** Milliseconds of engine time after reading a change in which a run held back for a page takes no snapshot on time:
 *  about what typing up to the page in view takes. */
const QUIET_AFTER_CHANGE = 250;

class Exit extends Error {
    readonly code: number;
    constructor(code: number) {
        super(`exit ${code}`);
        this.code = code;
    }
}

/** Why `Run.go` returned: the job ended, the page asked for is out, or the time was up. */
export type Stop = 'done' | 'held' | 'paused';

/** Where the states of a run came from: runs, by number, each until an engine time, the last to where the run stands.
 *  Two runs with the same history up to an engine time were in the same state there. Immutable. */
type Lineage = readonly (readonly [run: number, until: number])[];

/** The lineage `lineage` up to engine time `cpu`. */
function upTo(lineage: Lineage, cpu: number): Lineage {
    const out: (readonly [number, number])[] = [];
    for (const [run, until] of lineage) {
        if (until >= cpu) {
            out.push([run, cpu]);
            break;
        }
        out.push([run, until]);
    }
    return out;
}

let runs = 0;

export class Run {
    readonly machine: Machine;
    readonly job: JobSettings;
    readonly project: Project;
    /** The snapshots taken, in order, but those `take` handed out: the run keeps no other. */
    readonly snapshots: Snapshot[] = [];
    /** The pages shipped out: the page's number and the engine time when it was out. */
    readonly pages: (readonly [page: number, cpu: number])[];
    /** The engine's exit code once the job ended. */
    exitCode: number | null = null;

    #every: number;
    readonly #now: () => number;
    readonly #lineage: Lineage;
    /** The snapshot the run goes on from, until it has started: then the run no longer holds it (nor, through it, the
     *  run it was taken from). */
    #from: Snapshot | null;
    /** The latest snapshot taken, else `#from`. */
    #last: Snapshot | null;
    /** The run paused where no snapshot was due, and took none: the machine's memory is where it stands, and is
     *  captured only when something needs it (`keep`, `preview`, another owner of the machine). */
    #uncaptured = false;
    #released = false;
    readonly #observations: Observation[];
    #files: Map<string, FileSeen>;
    #descriptors: Map<number, Descriptor>;
    #nextDescriptor: number;
    #outputs: Map<string, Output>;
    #made: Set<string>;
    #cpu: number;
    #lastSnapshot: number;
    #started = false;
    #clock = 0;
    #until = Infinity;
    #deadline = Infinity;
    #stop = false;
    /** For each file of `changes` that this run reads line by line: from where a read asks for a snapshot (the start
     *  of the line `BEFORE_CHANGE` lines before the change's), and the change's offset. */
    readonly #changes: ReadonlyMap<string, { readonly from: number; readonly at: number }>;
    /** A read asked for a snapshot at the next pause point. */
    #soon = false;
    /** The engine time at which the run first read a line with a change in it; null before that. */
    #changedAt: number | null = null;
    readonly #host: HostImports;

    constructor(options: RunOptions) {
        this.machine = options.machine;
        this.job = options.job;
        this.project = options.project;
        this.#every = options.snapshotEvery ?? Infinity;
        this.#now = options.now ?? ((): number => performance.now());
        const from = options.from ?? null;
        this.#from = from;
        this.#last = from;
        const id = ++runs;
        this.#lineage = from === null ? [[id, Infinity]] : [...upTo(from.run.#lineage, from.cpu), [id, Infinity]];
        if (from === null) {
            this.#descriptors = new Map<number, Descriptor>([
                [0, { kind: 'null' }],
                [1, { kind: 'out', path: '<stdout>', pos: 0 }],
                [2, { kind: 'out', path: '<stderr>', pos: 0 }],
            ]);
            this.#nextDescriptor = 3;
            this.#outputs = new Map();
            this.#made = new Set();
            this.#observations = [];
            this.#files = new Map();
            this.#cpu = 0;
            this.pages = [];
        } else {
            if (from.run.job !== options.job) throw new Error('the snapshot is of another job');
            // What the earlier run read of the project is the same in this project (the precondition), but this run
            // reads on in this project's bytes: its open files and what it has seen of each are moved onto them.
            const current = (path: string, was: Uint8Array): Uint8Array => {
                const now = readAt(options.job, options.project, path);
                if (now === null) throw new Error(`the snapshot does not fit the project: ${path} is gone`);
                return now === was ? was : now;
            };
            this.#descriptors = new Map([...from.descriptors].map(([fd, d]) => [fd, d.kind === 'in' && d.project ? { ...d, data: current(d.path, d.data) } : { ...d }]));
            this.#nextDescriptor = from.nextDescriptor;
            // Another run's bytes: copied at the first write.
            this.#outputs = new Map([...from.outputs].map(([path, o]) => [path, { bytes: o.bytes, length: o.length, shared: Infinity }]));
            this.#made = new Set(from.made);
            this.#observations = from.run.#observations.slice(0, from.observations);
            this.#files = new Map([...from.files].map(([path, seen]) => [path, { ...seen, data: current(path, seen.data) }]));
            this.#cpu = from.cpu;
            this.pages = from.run.pages.slice(0, from.pages);
        }
        this.#lastSnapshot = this.#cpu;
        const changes = new Map<string, { from: number; at: number }>();
        for (const [path, at] of options.changes ?? []) {
            const data = readAt(options.job, options.project, path);
            if (data === null || BINARY.test(path)) continue;
            // The start of the line of the change, then of each line before it.
            let start = lineStart(data, at);
            for (let line = 0; line < BEFORE_CHANGE && start > 0; line++) start = lineStart(data, start - 1);
            changes.set(path, { from: start, at });
        }
        this.#changes = changes;
        this.#host = this.#imports();
    }

    /** How many first pages the job's output has the same in run `a` where it stood at engine time `atA` and in run `b`
     *  where it stood at `atB` (each no further than where it stands): those both had shipped out by the latest
     *  engine time to which their states were the same (one went on from the other's snapshot, or both from a third
     *  run's), so they shipped them out alike. */
    static samePages(a: Run, atA: number, b: Run, atB: number): number {
        let shared = 0;
        const la = upTo(a.#lineage, Math.min(atA, a.#cpu));
        const lb = upTo(b.#lineage, Math.min(atB, b.#cpu));
        for (let i = 0; i < la.length && i < lb.length; i++) {
            const [ra, ua] = la[i] ?? [0, 0];
            const [rb, ub] = lb[i] ?? [0, 0];
            if (ra !== rb) break;
            shared = Math.min(ua, ub);
            if (ua !== ub) break;
        }
        let n = 0;
        for (const [, cpu] of a.pages) if (cpu <= shared) n++;
        return n;
    }

    /** The engine time at which this run first read a line in which its project differs from the one before
     *  (`RunOptions.changes`); null when it has not, so far. */
    get changedAt(): number | null {
        return this.#changedAt;
    }

    /** The latest snapshot of this run that can be gone on from: null before its first snapshot of a run from the
     *  start, once the job ended, and after `release`. A pause for the deadline takes none unless one is due (see
     *  `keep`). */
    get last(): Snapshot | null {
        return this.#last;
    }

    /** The snapshots taken since the last call, in order; `snapshots` no longer has them, so that a snapshot the caller
     *  lets go of is freed (`last` stays). */
    take(): Snapshot[] {
        return this.snapshots.splice(0);
    }

    /** Milliseconds of engine time between two snapshots from now on (see `snapshotEvery`). */
    space(every: number): void {
        this.#every = every;
    }

    /** Takes a snapshot of where the run stands when it paused for the deadline without one, so that `last` is where
     *  it stands. */
    keep(): void {
        if (!this.#uncaptured) return;
        this.#uncaptured = false;
        this.#snapshot();
    }

    /** Lets go of where the run stands, for a run that will not be gone on with: it holds no snapshot then (those
     *  handed out by `take` are the caller's), and cannot `go` or `preview` again. */
    release(): void {
        this.#uncaptured = false;
        this.#last = null;
        this.#from = null;
        this.#released = true;
    }

    /** Whether the job ended. */
    get done(): boolean {
        return this.exitCode !== null;
    }

    /** Milliseconds the engine ran from the start of the job to where this run stands. */
    get cpu(): number {
        return this.#cpu;
    }

    /** The outputs so far, by absolute path (`<stdout>` and `<stderr>` for the two streams). The arrays are views:
     *  copy what must outlive the run's next step. */
    outputs(): Map<string, Uint8Array> {
        return new Map([...this.#outputs].map(([path, o]) => [path, o.bytes.subarray(0, o.length)]));
    }

    /** Runs the engine until the job ends ('done'), page `untilPage` is out ('held'), or the clock passes `deadline`
     *  ('paused'). Every return but 'done' leaves a snapshot of where the run stands (`last`), and the run goes on
     *  with another `go`, whatever used the machine in between. Precondition: not `done`. */
    go(limits: { readonly untilPage?: number; readonly deadline?: number } = {}): Stop {
        if (this.done) throw new Error('the job has ended');
        if (this.#released) throw new Error('the run was released');
        this.#until = limits.untilPage ?? Infinity;
        this.#deadline = limits.deadline ?? Infinity;
        this.#stop = this.pages.some(([page]) => page >= this.#until);
        // The page is out already: where the run stands (a snapshot, as at every pause) is where it is held.
        if (this.#stop && this.last !== null) return 'held';
        const machine = this.machine;
        try {
            for (let first = true; ; first = false) {
                let paused: number;
                if (!this.#started) {
                    this.#started = true;
                    if (this.#from === null) {
                        machine.start(this, this.#host);
                        const argv = this.#arguments();
                        this.#clock = this.#now();
                        paused = machine.exports.inc_main(this.job.args.length, argv);
                    } else {
                        machine.restore(this, this.#host, this.#from.memory);
                        this.#from = null;
                        this.#clock = this.#now();
                        paused = this.#resume();
                    }
                } else {
                    // Where this run stands is the machine's memory while it owns it, else its last snapshot: the
                    // machine had it taken before another owner took over.
                    const at = this.last;
                    if (first && machine.owner !== this && at !== null) machine.restore(this, this.#host, at.memory);
                    this.#uncaptured = false;
                    this.#clock = this.#now();
                    paused = this.#resume();
                }
                if (paused !== 1) throw new Error('the engine returned without pausing or ending');
                this.#tock();
                if (this.#stop || this.#due() || this.#now() < this.#deadline) this.#snapshot();
                else {
                    // Only the deadline: the snapshot waits until something needs it.
                    this.#uncaptured = true;
                    machine.beforeLeaving(this, () => this.keep());
                }
                if (this.#stop) return 'held';
                if (this.#now() >= this.#deadline) return 'paused';
            }
        } catch (e) {
            if (!(e instanceof Exit)) throw e;
            this.#tock();
            this.exitCode = e.code;
            // Nothing is gone on from an ended run: it holds no snapshot.
            this.#last = null;
            return 'done';
        }
    }

    /** The outputs the job would have if it ended where this run stands: the PDF then has its fonts, page tree and
     *  cross-reference table, so it can be shown. The run is not disturbed. Precondition: the run has paused. */
    preview(): Map<string, Uint8Array> {
        this.keep();
        const at = this.last;
        if (at === null) throw new Error('the run has not paused');
        const copy = new Run({ machine: this.machine, job: this.job, project: this.project, from: at, now: this.#now });
        this.machine.restore(copy, copy.#host, at.memory);
        try {
            const finish = this.machine.exports.inc_finish;
            if (finish === undefined) throw new Error('the program cannot end early');
            finish();
        } catch (e) {
            if (!(e instanceof Exit)) throw e;
        }
        return copy.outputs();
    }

    #resume(): number {
        const resume = this.machine.exports.inc_resume;
        if (resume === undefined) throw new Error('the program cannot go on after a pause');
        return resume();
    }

    #tock(): void {
        const t = this.#now();
        this.#cpu += t - this.#clock;
        this.#clock = t;
    }

    /** Whether a periodic snapshot is due where the run stands: `snapshotEvery` has passed since the last one, and the
     *  run is not typesetting towards a page it is held back for just after reading a change (`QUIET_AFTER_CHANGE`). */
    #due(): boolean {
        const quiet = this.#until !== Infinity && this.#changedAt !== null && this.#cpu - this.#changedAt < QUIET_AFTER_CHANGE;
        return this.#cpu - this.#lastSnapshot >= this.#every && !quiet;
    }

    /** Takes a snapshot of where the run stands. Precondition: the engine time is counted up to the pause (`#tock`). */
    #snapshot(): void {
        this.#soon = false;
        const outputs = new Map<string, { bytes: Uint8Array; length: number }>();
        for (const [path, o] of this.#outputs) {
            o.shared = Math.max(o.shared, o.length);
            outputs.set(path, { bytes: o.bytes, length: o.length });
        }
        const snapshot: Snapshot = {
            run: this,
            memory: this.machine.capture(),
            cpu: this.#cpu,
            pages: this.pages.length,
            descriptors: new Map([...this.#descriptors].map(([fd, d]) => [fd, { ...d }])),
            nextDescriptor: this.#nextDescriptor,
            outputs,
            made: new Set(this.#made),
            files: new Map(this.#files),
            observations: this.#observations.length,
        };
        this.snapshots.push(snapshot);
        this.#last = snapshot;
        this.#lastSnapshot = this.#cpu;
    }

    /** Writes the command line into the module's memory; returns the address of argv. */
    #arguments(): number {
        const x = this.machine.exports;
        const args = this.job.args.map(a => encoder.encode(`${a}\0`));
        const argv = x.inc_alloc(4 * (args.length + 1));
        const at = args.map(a => x.inc_alloc(a.length));
        const memory = this.machine.bytes();
        const view = new DataView(memory.buffer);
        for (const [i, a] of args.entries()) {
            const p = at[i] ?? 0;
            memory.set(a, p);
            this.machine.mark(p, a.length);
            view.setUint32(argv + 4 * i, p, true);
        }
        view.setUint32(argv + 4 * args.length, 0, true);
        this.machine.mark(argv, 4 * (args.length + 1));
        return argv;
    }

    /** Whether `path` is the project's root or under it. */
    #inProject(path: string): boolean {
        return relative(this.job, path) !== null;
    }

    #kind(path: string): Kind {
        return kindAt(this.job, this.project, path);
    }

    #read(path: string): Uint8Array | null {
        return readAt(this.job, this.project, path);
    }

    /** The entries of the directory `path` with what the run wrote and made in it so far, sorted by name. */
    #listNow(path: string, entries: readonly DirEntry[]): readonly DirEntry[] {
        const prefix = path === '/' ? '/' : `${path}/`;
        const own = new Map<string, 1 | 2>();
        for (const p of this.#outputs.keys()) if (p.startsWith(prefix) && !p.includes('/', prefix.length)) own.set(p.slice(prefix.length), 1);
        for (const p of this.#made) if (p.startsWith(prefix) && !p.includes('/', prefix.length)) own.set(p.slice(prefix.length), 2);
        return own.size === 0 ? entries : merged(own, entries);
    }

    #seen(path: string, data: Uint8Array, change: Partial<FileSeen>): void {
        const old = this.#files.get(path) ?? { data, read: 0, end: false, length: false, whole: false };
        this.#files.set(path, { ...old, ...change });
    }

    #imports(): HostImports {
        const machine = this.machine;
        const bytes = (): Uint8Array => machine.bytes();
        const view = (): DataView => new DataView(machine.exports.memory.buffer);
        const string = (p: number): string => {
            const m = bytes();
            let e = p;
            while (m[e] !== 0) e++;
            return decoder.decode(m.subarray(p, e));
        };
        const path = (p: number): string => absolute(this.job.cwd, string(p));
        const descriptor = (d: Descriptor): number => {
            const fd = this.#nextDescriptor++;
            this.#descriptors.set(fd, d);
            return fd;
        };
        const output = (p: string): Output => {
            let o = this.#outputs.get(p);
            if (o === undefined) {
                o = { bytes: new Uint8Array(65536), length: 0, shared: 0 };
                this.#outputs.set(p, o);
            }
            return o;
        };
        const writeStat = (kind: number, size: number, time: number, pKind: number, pSize: number, pTime: number): void => {
            const v = view();
            v.setInt32(pKind, kind, true);
            v.setFloat64(pSize, size, true);
            v.setFloat64(pTime, time, true);
            machine.mark(pKind, 4);
            machine.mark(pSize, 8);
            machine.mark(pTime, 8);
        };
        const u32 = (p: number, value: number): void => {
            view().setUint32(p, value, true);
            machine.mark(p, 4);
        };
        const u64 = (p: number, value: number): void => {
            view().setBigUint64(p, BigInt(value), true);
            machine.mark(p, 8);
        };
        const environment = (): Uint8Array[] => Object.entries(this.job.env).map(([k, v]) => encoder.encode(`${k}=${v}\0`));

        const inc = {
            tick: (): number => {
                this.#tock();
                // Just past a change, while held back for a page, a snapshot would hardly fit the next edit: none on time.
                return this.#stop || this.#soon || this.#due() || this.#clock >= this.#deadline ? 1 : 0;
            },
            page: (n: number): void => {
                this.#tock();
                this.pages.push([n, this.#cpu]);
                if (n >= this.#until) this.#stop = true;
            },
            open: (pPath: number, flags: number): number => {
                const p = path(pPath);
                if ((flags & O_ACCMODE) !== 0) {
                    // Written files live in the host, one set per run.
                    const o = output(p);
                    if ((flags & O_TRUNC) !== 0) {
                        o.length = 0;
                        if (o.shared > 0) {
                            o.bytes = new Uint8Array(65536);
                            o.shared = 0;
                        }
                    }
                    return descriptor({ kind: 'out', path: p, pos: (flags & O_APPEND) !== 0 ? o.length : 0 });
                }
                if (this.#outputs.has(p)) return descriptor({ kind: 'own', path: p, pos: 0 });
                const inProject = this.#inProject(p);
                const data = this.#read(p);
                if (data !== null) {
                    // That the file is there is seen, whatever is read of it.
                    if (inProject && !this.#files.has(p)) this.#seen(p, data, {});
                    return descriptor({ kind: 'in', path: p, data, project: inProject, pos: 0 });
                }
                if (this.#kind(p) === 2) {
                    const entries = listAt(this.job, this.project, p);
                    if (inProject) this.#observations.push(['list', p, listing(entries)]);
                    return descriptor({ kind: 'dir', entries: this.#listNow(p, entries), pos: 0 });
                }
                if (inProject) this.#observations.push(['absent', p]);
                if (this.#made.has(p)) return descriptor({ kind: 'dir', entries: this.#listNow(p, []), pos: 0 });
                return -ENOENT;
            },
            kind: (pPath: number): number => {
                const p = path(pPath);
                if (this.#outputs.has(p)) return 1;
                const k = this.#kind(p);
                if (this.#inProject(p)) this.#observations.push(['kind', p, k]);
                return k === 0 && this.#made.has(p) ? 2 : k;
            },
            stat: (pPath: number, pKind: number, pSize: number, pTime: number): number => {
                const p = path(pPath);
                const o = this.#outputs.get(p);
                let kind: Kind = 1;
                let size = o?.length ?? 0;
                let time = this.job.time;
                if (o === undefined) {
                    kind = this.#kind(p);
                    if (kind === 1) [size, time] = statAt(this.job, this.project, p);
                    if (this.#inProject(p)) this.#observations.push(['stat', p, kind, size]);
                    if (kind === 0 && this.#made.has(p)) kind = 2;
                }
                if (kind === 0) return -ENOENT;
                writeStat(kind, size, time, pKind, pSize, pTime);
                return 0;
            },
            fstat: (fd: number, pKind: number, pSize: number, pTime: number): number => {
                const d = this.#descriptors.get(fd);
                if (d === undefined) return -EBADF;
                let kind = 3;
                let size = 0;
                let time = this.job.time;
                if (d.kind === 'in') {
                    kind = 1;
                    size = d.data.length;
                    if (kindAt(this.job, this.project, d.path) === 1) [, time] = statAt(this.job, this.project, d.path);
                    if (d.project) this.#seen(d.path, d.data, { length: true });
                } else if (d.kind === 'dir') kind = 2;
                else if (d.kind === 'own' || (d.kind === 'out' && !d.path.startsWith('<'))) {
                    kind = 1;
                    size = this.#outputs.get(d.path)?.length ?? 0;
                }
                writeStat(kind, size, time, pKind, pSize, pTime);
                return 0;
            },
            zone: (): number => this.job.zone,
            getcwd: (pBuffer: number, size: number): number => {
                const b = encoder.encode(`${this.job.cwd}\0`);
                if (b.length > size) return -EINVAL;
                bytes().set(b, pBuffer);
                machine.mark(pBuffer, b.length);
                return b.length;
            },
            unlink: (pPath: number): number => (this.#outputs.delete(path(pPath)) ? 0 : -ENOENT),
            rename: (pFrom: number, pTo: number): number => {
                const from = path(pFrom);
                const o = this.#outputs.get(from);
                if (o === undefined) return -ENOENT;
                this.#outputs.set(path(pTo), o);
                this.#outputs.delete(from);
                return 0;
            },
            mkdir: (pPath: number): number => {
                const p = path(pPath);
                if (this.#outputs.has(p) || this.#made.has(p)) return -EEXIST;
                const k = this.#kind(p);
                if (this.#inProject(p)) this.#observations.push(['kind', p, k]);
                if (k !== 0) return -EEXIST;
                // A directory is made in one that is there. That one is asked about as the engine would ask.
                const above = p.slice(0, p.lastIndexOf('/')) || '/';
                if (!this.#made.has(above)) {
                    const ka = this.#kind(above);
                    if (this.#inProject(above)) this.#observations.push(['kind', above, ka]);
                    if (ka !== 2) return -ENOENT;
                }
                this.#made.add(p);
                return 0;
            },
            readdir: (fd: number, pBuffer: number, count: number): number => {
                const d = this.#descriptors.get(fd);
                if (d?.kind !== 'dir') return -EBADF;
                const v = view();
                const m = bytes();
                let n = 0;
                // Records of `struct dirent`: inode 8 bytes, offset 8, record length 2, type 1, name.
                for (let entry = d.entries[d.pos]; entry !== undefined && n + DIRENT <= count; entry = d.entries[d.pos]) {
                    const o = pBuffer + n;
                    m.fill(0, o, o + DIRENT);
                    v.setBigUint64(o, BigInt(d.pos + 1), true);
                    v.setBigInt64(o + 8, BigInt(d.pos + 1), true);
                    v.setUint16(o + 16, DIRENT, true);
                    v.setUint8(o + 18, entry.kind === 2 ? 4 : 8);
                    m.set(encoder.encode(entry.name).subarray(0, 255), o + 19);
                    d.pos++;
                    n += DIRENT;
                }
                machine.mark(pBuffer, n);
                return n;
            },
        };

        const wasi = {
            // Outputs live in the host: there is nothing to flush to.
            fd_sync: (): number => 0,
            fd_close: (fd: number): number => (this.#descriptors.delete(fd) ? 0 : EBADF),
            proc_exit: (code: number): never => {
                throw new Exit(code);
            },
            clock_time_get: (_id: number, _precision: bigint, pTime: number): number => {
                view().setBigUint64(pTime, BigInt(Math.round(this.job.time)) * 1_000_000_000n, true);
                machine.mark(pTime, 8);
                return 0;
            },
            environ_sizes_get: (pCount: number, pSize: number): number => {
                const e = environment();
                u32(pCount, e.length);
                u32(
                    pSize,
                    e.reduce((n, s) => n + s.length, 0),
                );
                return 0;
            },
            environ_get: (pPointers: number, pBuffer: number): number => {
                let at = pBuffer;
                for (const [i, s] of environment().entries()) {
                    u32(pPointers + 4 * i, at);
                    bytes().set(s, at);
                    machine.mark(at, s.length);
                    at += s.length;
                }
                return 0;
            },
            fd_write: (fd: number, pVectors: number, count: number, pWritten: number): number => {
                const d = this.#descriptors.get(fd);
                if (d?.kind !== 'out') return EBADF;
                const v = view();
                const m = bytes();
                const o = output(d.path);
                let total = 0;
                for (let i = 0; i < count; i++) {
                    const p = v.getUint32(pVectors + 8 * i, true);
                    const n = v.getUint32(pVectors + 8 * i + 4, true);
                    if (d.pos + n > o.bytes.length || d.pos < o.shared) {
                        // More room, or bytes a snapshot owns: those stay as they are, the output goes on in a copy.
                        const grown = new Uint8Array(Math.max(d.pos + n > o.bytes.length ? o.bytes.length * 2 : o.bytes.length, d.pos + n));
                        grown.set(o.bytes.subarray(0, o.length));
                        o.bytes = grown;
                        o.shared = 0;
                    }
                    o.bytes.set(m.subarray(p, p + n), d.pos);
                    d.pos += n;
                    if (d.pos > o.length) o.length = d.pos;
                    total += n;
                }
                u32(pWritten, total);
                return 0;
            },
            fd_read: (fd: number, pVectors: number, count: number, pRead: number): number => {
                const d = this.#descriptors.get(fd);
                if (d === undefined || d.kind === 'out' || d.kind === 'dir') return EBADF;
                if (d.kind === 'null') {
                    u32(pRead, 0);
                    return 0;
                }
                const own = d.kind === 'own' ? this.#outputs.get(d.path) : undefined;
                const data = d.kind === 'in' ? d.data : (own?.bytes.subarray(0, own.length) ?? new Uint8Array(0));
                const observed = d.kind === 'in' && d.project;
                const lines = observed && !BINARY.test(d.path);
                const v = view();
                const m = bytes();
                let total = 0;
                for (let i = 0; i < count; i++) {
                    const p = v.getUint32(pVectors + 8 * i, true);
                    const want = v.getUint32(pVectors + 8 * i + 4, true);
                    if (want === 0) continue;
                    let n = Math.min(want, data.length - d.pos);
                    if (lines && n > 0) {
                        const newline = data.indexOf(10, d.pos);
                        if (newline >= 0 && newline - d.pos + 1 < n) n = newline - d.pos + 1;
                    }
                    if (n <= 0) {
                        if (observed) this.#seen(d.path, data, { end: true });
                        break;
                    }
                    m.set(data.subarray(d.pos, d.pos + n), p);
                    machine.mark(p, n);
                    const change = lines ? this.#changes.get(d.path) : undefined;
                    if (change !== undefined) {
                        if (d.pos + n > change.at) {
                            if (this.#changedAt === null) {
                                this.#tock();
                                this.#changedAt = this.#cpu;
                            }
                        } else if (d.pos + n >= change.from) this.#soon = true;
                    }
                    if (observed) {
                        const seen = this.#files.get(d.path);
                        const read = seen?.read ?? 0;
                        if (d.pos > read) this.#seen(d.path, data, { whole: true });
                        else if (d.pos + n > read) this.#seen(d.path, data, { read: d.pos + n });
                    }
                    d.pos += n;
                    total += n;
                    if (lines) break;
                }
                u32(pRead, total);
                return 0;
            },
            fd_seek: (fd: number, offset: bigint, whence: number, pPosition: number): number => {
                const d = this.#descriptors.get(fd);
                if (d === undefined || d.kind === 'null' || d.kind === 'dir') return EBADF;
                let base = 0;
                if (whence === 1) base = d.pos;
                else if (whence === 2) {
                    if (d.kind === 'in') {
                        base = d.data.length;
                        if (d.project) this.#seen(d.path, d.data, { length: true });
                    } else base = this.#outputs.get(d.path)?.length ?? 0;
                }
                d.pos = base + Number(offset);
                u64(pPosition, d.pos);
                return 0;
            },
        };

        // What the C library links but the engine does not use: processes, sockets, links.
        const env = {
            emscripten_notify_memory_growth: (): void => undefined,
            __syscall_pipe: (): number => -ENOSYS,
            __syscall_readlinkat: (): number => -EINVAL,
            __syscall_rmdir: (): number => -ENOSYS,
            _emscripten_system: (): number => -1,
            __syscall_connect: (): number => -ENOSYS,
            __syscall_socket: (): number => -ENOSYS,
            // What LuaTeX's libraries link beyond that. A file opened again under the number of an open one (the C
            // library's freopen, by which Lua loads a compiled file: it opens the file anew, gives it the old number
            // and closes the new one, so the two never read side by side and each may have a position of its own).
            __syscall_dup3: (from: number, to: number): number => {
                const d = this.#descriptors.get(from);
                if (d === undefined) return -EBADF;
                this.#descriptors.set(to, { ...d });
                return to;
            },
            // A file's times are the job's time, whatever a program sets them to.
            __syscall_utimensat: (): number => 0,
            // Lua's socket library, and what its file system library has for directories and links: refused.
            __syscall_chdir: (): number => -ENOSYS,
            __syscall_symlinkat: (): number => -ENOSYS,
            __syscall_poll: (): number => -ENOSYS,
            __syscall__newselect: (): number => -ENOSYS,
            __syscall_accept4: (): number => -ENOSYS,
            __syscall_bind: (): number => -ENOSYS,
            __syscall_listen: (): number => -ENOSYS,
            __syscall_getpeername: (): number => -ENOSYS,
            __syscall_getsockname: (): number => -ENOSYS,
            __syscall_getsockopt: (): number => -ENOSYS,
            __syscall_recvfrom: (): number => -ENOSYS,
            __syscall_sendto: (): number => -ENOSYS,
            _emscripten_lookup_name: (): number => 0,
            // EAI_NONAME: no name resolves.
            getaddrinfo: (): number => -2,
            getnameinfo: (): number => -2,
        };
        return { inc, wasi_snapshot_preview1: wasi, env };
    }

    /** Whether a run of the same job on `project` would be this run again, byte for byte: everything this run observed
     *  of its project is the same in `project`. Precondition: `done`. */
    repeats(project: Project): boolean {
        if (!this.done) throw new Error('the job has not ended');
        return Run.fits({ run: this, files: this.#files, observations: this.#observations.length }, project);
    }

    /** Whether everything this run had observed of the project before `snapshot` is the same in `project`. */
    static fits(snapshot: Pick<Snapshot, 'run' | 'files' | 'observations'>, project: Project, memo: FitMemo = new FitMemo()): boolean {
        const run = snapshot.run;
        // Observations only accumulate along a run: its first one that fails decides for every later snapshot.
        let failing = memo.failing.get(run);
        if (failing === undefined) {
            failing = run.#observations.findIndex(o => !holds(run, o, project));
            if (failing < 0) failing = Infinity;
            memo.failing.set(run, failing);
        }
        if (snapshot.observations > failing) return false;
        for (const [path, seen] of snapshot.files) {
            const now = readAt(run.job, project, path);
            if (now === null) return false;
            if (now === seen.data) continue;
            let byNow = memo.common.get(seen.data);
            if (byNow === undefined) memo.common.set(seen.data, (byNow = new Map<Uint8Array, number>()));
            let common = byNow.get(now);
            if (common === undefined) byNow.set(now, (common = commonPrefix(seen.data, now)));
            const equal = common === seen.data.length && now.length === seen.data.length;
            if (seen.whole ? !equal : common < seen.read || (seen.end && now.length !== seen.read) || (seen.length && now.length !== seen.data.length)) return false;
        }
        return true;
    }
}

/** What `Run.fits` has worked out for one project, to be shared between the snapshots asked about. */
export class FitMemo {
    readonly failing = new Map<Run, number>();
    /** Bytes read by a run, then bytes of the project asked about: how many leading bytes the two share. */
    readonly common = new Map<Uint8Array, Map<Uint8Array, number>>();
}

/** The offset of the start of the line of `data` that byte `i` is in (`i` may be the length: the line after the last
 *  newline). */
function lineStart(data: Uint8Array, i: number): number {
    return i <= 0 ? 0 : data.lastIndexOf(10, i - 1) + 1;
}

function listing(entries: readonly DirEntry[]): string {
    return entries.map(e => `${e.name}\t${e.kind}`).join('\n');
}

function holds(run: Run, o: Observation, project: Project): boolean {
    const kind = kindAt(run.job, project, o[1]);
    if (o[0] === 'absent') return kind === 0;
    if (o[0] === 'kind') return kind === o[2];
    if (o[0] === 'stat') return kind === o[2] && (kind !== 1 || statAt(run.job, project, o[1])[0] === o[3]);
    return kind === 2 && listing(listAt(run.job, project, o[1])) === o[2];
}

/** The path, in the project, of the absolute path `path`; null when `path` is outside the project. */
function relative(job: JobSettings, path: string): string | null {
    if (path === job.root) return '';
    return path.startsWith(`${job.root}/`) ? path.slice(job.root.length + 1) : null;
}

/** What `path` names for a run of `job` on `project`. */
function kindAt(job: JobSettings, project: Project, path: string): Kind {
    const rel = relative(job, path);
    return rel === null ? job.tree.kind(path) : projectKind(project, rel);
}

/** The bytes of the file at `path` for a run of `job` on `project`; null when `path` is not a file. */
function readAt(job: JobSettings, project: Project, path: string): Uint8Array | null {
    const rel = relative(job, path);
    return rel === null ? job.tree.read(path) : (project.get(rel) ?? null);
}

/** The length and the time of the file at `path` for a run of `job` on `project`: a file of the project has the
 *  job's time, a file of the tree its own when the tree knows it. Precondition: `kindAt(job, project, path) === 1`. */
function statAt(job: JobSettings, project: Project, path: string): [size: number, time: number] {
    const rel = relative(job, path);
    return rel === null ? [job.tree.size(path), job.tree.time(path) ?? job.time] : [project.get(rel)?.length ?? 0, job.time];
}

/** The entries of the directory `path` for a run of `job` on `project`, sorted by name.
 *  Precondition: `kindAt(job, project, path) === 2`. */
function listAt(job: JobSettings, project: Project, path: string): readonly DirEntry[] {
    const rel = relative(job, path);
    return rel === null ? job.tree.list(path) : (projectList(project, rel) ?? []);
}

/** The entries `under` with the entries `over` in place of those of the same name and beside the others, sorted by
 *  name. */
function merged(over: ReadonlyMap<string, 1 | 2>, under: readonly DirEntry[]): readonly DirEntry[] {
    const entries = new Map<string, 1 | 2>(under.map(e => [e.name, e.kind]));
    for (const [name, kind] of over) entries.set(name, kind);
    return [...entries].map(([name, kind]): DirEntry => ({ name, kind })).toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The snapshot furthest into its job, among `snapshots`, that fits `project`; null when none does. */
export function furthest(snapshots: Iterable<Snapshot>, project: Project): Snapshot | null {
    const memo = new FitMemo();
    for (const s of [...snapshots].toSorted((a, b) => b.cpu - a.cpu)) if (Run.fits(s, project, memo)) return s;
    return null;
}
