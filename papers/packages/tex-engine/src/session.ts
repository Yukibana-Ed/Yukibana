/** A job that is run again and again while its project is edited, each time from the furthest snapshot that still
 *  fits, with the snapshots kept within a memory budget. */
import type { Project } from './files.ts';
import { Holding, Machine } from './memory.ts';
import { FitMemo, Run, type JobSettings, type Snapshot, type Stop } from './run.ts';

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
        // The run before is not gone on with: it lets go of where it stands.
        this.#run?.release();
        this.#run = new Run({
            machine: this.machine,
            job: this.job,
            project,
            snapshotEvery: this.#spacing(),
            ...(from === null ? {} : { from }),
            ...(this.#now === undefined ? {} : { now: this.#now }),
        });
        return { from: from?.cpu ?? 0, pages: from?.pages ?? 0 };
    }

    /** Advances the current run: see `Run.go`. Precondition: `edit` was called and the run has not ended. */
    advance(limits: { readonly untilPage?: number; readonly deadline?: number } = {}): Stop {
        const stop = this.run.go(limits);
        if (stop === 'done') this.#job = this.run.cpu;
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

    /** Drops snapshots until the rest is within the budget: first those that do not fit the current project; then, of
     *  those that fit, the one with its neighbours in job order nearest each other, again and again, so that the rest
     *  are about evenly spread over the job and an edit anywhere has one about as near before it. The first snapshot of
     *  the job, the last, and `keep` are never dropped. */
    #prune(keep: Snapshot | null): void {
        if (this.held <= this.#budget) return;
        for (const [s, fits] of this.#kept) {
            if (fits || s === keep) continue;
            this.#drop(s);
        }
        while (this.held > this.#budget) {
            const order = [...this.#kept.keys()].toSorted((a, b) => a.cpu - b.cpu);
            // As many as the budget is exceeded by, in proportion (the snapshots hold about as much each), at least one.
            const drop = Math.max(1, Math.ceil(order.length * (1 - this.#budget / this.held)));
            let dropped = 0;
            while (dropped < drop) {
                let at = -1;
                let gap = Infinity;
                for (let i = 1; i < order.length - 1; i++) {
                    const s = order[i];
                    const g = (order[i + 1]?.cpu ?? 0) - (order[i - 1]?.cpu ?? 0);
                    if (s !== keep && g < gap) {
                        gap = g;
                        at = i;
                    }
                }
                const s = order[at];
                if (s === undefined) break;
                this.#drop(s);
                order.splice(at, 1);
                dropped++;
            }
            if (dropped === 0) return;
        }
    }

    #drop(s: Snapshot): void {
        if (this.#kept.delete(s)) this.#holding.delete(s.memory);
    }
}
