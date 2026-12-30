import type { FileContents } from '@yukibana/papers-frame-protocol';
import type { Flavor } from '@yukibana/papers-tex-engine';

/** What the frame sends the worker that keeps a LaTeX document built (latex-worker.ts). */
export type ToLatexWorker =
    /** The project is now what it was with `changes` applied (`contents` null: the file is gone), and `root` is the
     *  document: build it with `flavor`'s LaTeX. Replaces any build still running. `view` is the page the reader
     *  looks at (from 1; null: none): a pass gives its pages so far once it has made that page (`Latex.watch`). */
    | {
          readonly type: 'build';
          readonly id: number;
          readonly changes: readonly (readonly [path: string, contents: FileContents | null])[];
          readonly root: string;
          readonly flavor: Flavor;
          readonly view: number | null;
      }
    /** Start fetching these TeX Live files (paths from its root), which the project's earlier builds read: a build that
     *  reads one takes it from there instead of fetching it then. */
    | { readonly type: 'ahead'; readonly paths: readonly string[] }
    /** Stop working on the current build: another one is about to be asked for. */
    | { readonly type: 'stop' };

/** What the worker sends back. */
export type FromLatexWorker =
    /** The engine, the format and TeX Live's file database are loaded. */
    | { readonly type: 'ready'; readonly ms: number }
    /** They could not be loaded: the worker builds nothing; or, with `flavor`, that flavor's engine could not be
     *  loaded, and the worker builds no document of that flavor. */
    | { readonly type: 'unavailable'; readonly flavor?: Flavor; readonly detail: string }
    /** A pass of build `id` finished, or, `partial`, gave its first `pages` pages while it goes on (the pages after
     *  them are not in `pdf`). `settled`: no further pass follows. */
    | {
          readonly type: 'pass';
          readonly id: number;
          readonly ok: boolean;
          readonly partial: boolean;
          readonly pages: number;
          /** The pass's number among those the worker sent (`LatexResult.serial`), and how many first pages of `pdf`
           *  are those of the one numbered one less (`LatexResult.same`). */
          readonly serial: number;
          readonly same: number;
          readonly pdf: Uint8Array | null;
          /** The SyncTeX of `pdf`, as text. */
          readonly synctex: string | null;
          readonly log: string;
          readonly pass: number;
          readonly settled: boolean;
          readonly ms: number;
          /** The TeX Live files fetched one at a time since the worker started, from TeX Live's root. */
          readonly fetched: readonly string[];
          /** Milliseconds biber took for this build so far (0: what it reads had not changed). */
          readonly biberMs: number;
          /** Why the bibliography is not the one the document's biblatex asks for (`LatexResult.biberUnsupported`):
           *  the document is to be built another way. */
          readonly biberUnsupported: string | null;
      }
    /** Build `id` ended without a pass finishing: a file of TeX Live could not be fetched, or the engine broke. */
    | { readonly type: 'failed'; readonly id: number; readonly message: string };
