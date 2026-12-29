import { ASSETS } from './asset-path.ts';
/** biber (packages/biber, a port of biber 2.24 to Rust), which makes the bibliography of a biblatex document between
 *  the incremental passes of our pdfTeX, LuaTeX or XeTeX.
 *
 *  Its module is built from packages/biber's sources by the Assets workflow (.github/workflows/papers-assets.yml) and
 *  served from the bucket under its build's name, the version of `@yukibana/papers-biber`. A module is never
 *  replaced: a change to biber that changes what it makes is a new version, uploaded beside the old one, and then
 *  named here. */

/** The build the origin serves. */
export const BIBER_BUILD = '0.1.0';

/** The module, at `/engine/biber/<this>`. */
export const BIBER_MODULE = 'biber.wasm';

const BIBER_PATH = `${ASSETS}/engine/biber/`;
/** The address of biber's file `file`, which names the build (as `pdftexUrl`). */
export function biberUrl(file: string): string {
    return `${BIBER_PATH}${file}?build=${BIBER_BUILD}`;
}
/** The build that the request with the query `search` asks for; null when it names none that could exist. */
export function requestedBiberBuild(search: URLSearchParams): string | null {
    const named = search.get('build');
    return named !== null && /^\d+\.\d+\.\d+$/.test(named) ? named : null;
}

/** The bucket key of `/engine/biber/<file>` of the build `build`, or null for a file that is not biber's. */
export function biberAssetKey(file: string, build: string = BIBER_BUILD): string | null {
    return file === BIBER_MODULE ? `biber/${build}/${file}` : null;
}
