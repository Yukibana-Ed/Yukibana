/** A job that is run again and again while its project is edited, each time from the furthest snapshot that still
 *  fits, with the snapshots kept within a memory budget. */
import { commonPrefix, type Project } from './files.ts';
import { Holding, Machine } from './memory.ts';
import { FitMemo, Run, type JobSettings, type Snapshot, type Stop } from './run.ts';

/** Snapshots kept, whatever the budget, before where the latest edit was read. */
const NEAR = 6;
/** What a prune leaves of the budget at most. */
const PRUNE_TO = 0.9;

export interface SessionOptions {
    /** The engine, compiled. */
    readonly module: WebAssembly.Module;
    readonly job: JobSettings;
    /** Milliseconds of engine time between snapshots. Default 30. */
    readonly snapshotEvery?: number;
    /** Bytes the snapshots may hold together. Default 256 MiB. */
    readonly budget?: number;
    readonly now?: () => number;
    /** Check the engine's write tracking at every capture and restore (slow: for tests). */
    readonly verify?: boolean;
}

/** What `Session.edit` found. */
export interface Resumption {
    /** Engine time of the snapshot the new run goes on from; 0 when it starts the job again. */
    readonly from: number;
    /** Pages that were shipped out before that snapshot: they are as in the run it was taken from. */
    readonly pages: number;
}

export class Session {
    readonly machine: Machine;
    readonly job: JobSettings;
    readonly #every: number;
    readonly #budget: number;
    readonly #now: (() => number) | undefined;
    /** Every snapshot kept, with whether it fits the current project. */
    readonly #kept = new Map<Snapshot, boolean>();
    /** The bytes the memory images of `#kept` hold: counted as snapshots come and go, since a run that works in
     *  slices asks after every slice. */
    readonly #holding = new Holding();
    #run: Run | null = null;
    /** Engine time of the latest run that ended: how long the job is. */
    #job = 0;
    /** The engine time at which a run of the session last read a line that its edit had changed (`Run.changedAt`):
     *  where the next edit is likeliest to be. Null before any. */
    #changedAt: number | null = null;

    constructor(options: SessionOptions) {
        this.machine = new Machine(options.module, { verify: options.verify ?? false });
        this.job = options.job;
        this.#every = options.snapshotEvery ?? 30;
        this.#budget = options.budget ?? 256 * 2 ** 20;
        this.#now = options.now;
    }

    /** The run of the current project. Precondition: `edit` was called. */
    get run(): Run {
        if (this.#run === null) throw new Error('the session has no project yet');
        return this.#run;
    }

    /** Bytes the kept snapshots hold. */
    get held(): number {
        return this.#holding.bytes;
    }

    /** How many snapshots are kept. */
    get snapshots(): number {
        return this.#kept.size;
    }

    /** Makes `project` the current project: its run goes on from the furthest kept snapshot that fits it, or starts
     *  the job when none does. The run is not advanced. */
    edit(project: Project): Resumption {
        // Where the run stands may be the furthest that fits.
        this.#run?.keep();
        this.#collect();
        const memo = new FitMemo();
        let from: Snapshot | null = null;
        for (const s of this.#kept.keys()) {
            const fits = Run.fits(s, project, memo);
            this.#kept.set(s, fits);
            if (fits && (from === null || s.cpu > from.cpu)) from = s;
        }
        this.#prune(from);
        const before = this.#run;
        // The run before is not gone on with: it lets go of where it stands.
        before?.release();
        this.#run = new Run({
            machine: this.machine,
            job: this.job,
            project,
            snapshotEvery: this.#spacing(),
            ...(from === null ? {} : { from }),
            ...(this.#now === undefined ? {} : { now: this.#now }),
            ...(before === null ? {} : { changes: changes(before, project) }),
        });
        return { from: from?.cpu ?? 0, pages: from?.pages ?? 0 };
    }

    /** Advances the current run: see `Run.go`. Precondition: `edit` was called and the run has not ended. */
    advance(limits: { readonly untilPage?: number; readonly deadline?: number } = {}): Stop {
        const stop = this.run.go(limits);
        if (stop === 'done') this.#job = this.run.cpu;
        this.#changedAt = this.run.changedAt ?? this.#changedAt;
        this.#collect();
        this.#prune(this.run.last);
        this.run.space(this.#spacing());
        return stop;
    }

    /** Milliseconds of engine time between snapshots of the current run: `snapshotEvery`, or more once the budget
     *  holds fewer snapshots than that would take over the whole job, about as many as the budget holds over the job
     *  (at the bytes a kept snapshot holds now), since pruning would leave no more. */
    #spacing(): number {
        const n = this.#kept.size;
        if (n === 0 || this.#job === 0) return this.#every;
        const fit = this.#budget / (this.held / n);
        return Math.max(this.#every, this.#job / fit);
    }

    #collect(): void {
        const run = this.#run;
        if (run === null) return;
        const taken = run.take();
        if (taken.length === 0) return;
        for (const s of taken) {
            if (this.#kept.has(s)) continue;
            this.#kept.set(s, true);
            this.#holding.add(s.memory);
        }
    }

    /** When the snapshots hold more than the budget, drops some: first those that do not fit the current project; then,
     *  until the rest hold `PRUNE_TO` of the budget or less, of those that fit, the one with its neighbours in job
     *  order nearest each other, again and again, so that the rest
     *  are about evenly spread over the job and an edit anywhere has one about as near before it. The first snapshot of
     *  the job, the last, `keep`, and the `NEAR` snapshots last before where the latest edit was read (`#changedAt`,
     *  the likeliest place of the next edit: typing goes on there) are never dropped. */
    #prune(keep: Snapshot | null): void {
        if (this.held <= this.#budget) return;
        for (const [s, fits] of this.#kept) {
            if (fits || s === keep) continue;
            this.#drop(s);
        }
        // Below the budget by a margin, so that a run that goes on does not prune again at every pause.
        const target = this.#budget * PRUNE_TO;
        if (this.held <= target) return;
        const order = [...this.#kept.keys()].toSorted((a, b) => a.cpu - b.cpu);
        const changedAt = this.#changedAt;
        const near = new Set(changedAt === null ? [] : order.filter(s => s.cpu <= changedAt).slice(-NEAR));
        // The snapshots in job order, linked, and those that may go by the distance between their neighbours,
        // nearest first; an entry whose neighbours changed since it was queued is stale.
        const before = new Map<Snapshot, Snapshot>();
        const after = new Map<Snapshot, Snapshot>();
        for (let i = 1; i < order.length; i++) {
            const a = order[i - 1];
            const b = order[i];
            if (a === undefined || b === undefined) continue;
            after.set(a, b);
            before.set(b, a);
        }
        const queue = new Heap<{ readonly s: Snapshot; readonly gap: number }>((x, y) => x.gap - y.gap);
        const gapOf = (s: Snapshot): number | null => {
            const a = before.get(s);
            const b = after.get(s);
            return a === undefined || b === undefined || s === keep || near.has(s) ? null : b.cpu - a.cpu;
        };
        const enqueue = (s: Snapshot | undefined): void => {
            if (s === undefined) return;
            const gap = gapOf(s);
            if (gap !== null) queue.push({ s, gap });
        };
        for (const s of order) enqueue(s);
        while (this.held > target) {
            const next = queue.pop();
            if (next === undefined) return;
            const { s, gap } = next;
            if (!this.#kept.has(s) || gapOf(s) !== gap) continue;
            this.#drop(s);
            const a = before.get(s);
            const b = after.get(s);
            if (a !== undefined && b !== undefined) {
                after.set(a, b);
                before.set(b, a);
            }
            enqueue(a);
            enqueue(b);
        }
    }

    #drop(s: Snapshot): void {
        if (this.#kept.delete(s)) this.#holding.delete(s.memory);
    }
}

/** Where `project` differs from the project of `run`, by absolute path of a file: the offset of its first byte that
 *  differs, 0 for a file that is new (`RunOptions.changes`). */
function changes(run: Run, project: Project): Map<string, number> {
    const out = new Map<string, number>();
    const root = run.job.root;
    for (const [rel, bytes] of project) {
        const was = run.project.get(rel);
        if (was === bytes) continue;
        const common = was === undefined ? 0 : commonPrefix(was, bytes);
        if (was !== undefined && common === was.length && common === bytes.length) continue;
        out.set(rel === '' ? root : `${root}/${rel}`, common);
    }
    return out;
}

/** A binary heap: `pop` gives the least element by `order`. */
class Heap<T> {
    readonly #items: T[] = [];
    readonly #order: (a: T, b: T) => number;

    constructor(order: (a: T, b: T) => number) {
        this.#order = order;
    }

    /** The item at `i`. Precondition: `i` is in the heap. */
    #at(i: number): T {
        const item = this.#items[i];
        if (item === undefined) throw new Error(`no item ${i} in the heap`);
        return item;
    }

    push(item: T): void {
        const items = this.#items;
        items.push(item);
        for (let i = items.length - 1; i > 0;) {
            const up = (i - 1) >> 1;
            const parent = this.#at(up);
            if (this.#order(item, parent) >= 0) break;
            items[i] = parent;
            items[up] = item;
            i = up;
        }
    }

    pop(): T | undefined {
        const items = this.#items;
        const top = items[0];
        const last = items.pop();
        if (items.length === 0 || last === undefined) return top;
        items[0] = last;
        for (let i = 0; ;) {
            const l = 2 * i + 1;
            const r = l + 1;
            let least = i;
            if (l < items.length && this.#order(this.#at(l), this.#at(least)) < 0) least = l;
            if (r < items.length && this.#order(this.#at(r), this.#at(least)) < 0) least = r;
            if (least === i) break;
            const t = this.#at(i);
            items[i] = this.#at(least);
            items[least] = t;
            i = least;
        }
        return top;
    }
}
