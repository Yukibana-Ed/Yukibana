import { existsSync, readFileSync } from 'node:fs';
import { Biber } from '../ts/index.ts';

/** The module the tests run: the file `BIBER_WASM` names, else this folder's release build; null when neither is there
 *  (the tests that run biber are then skipped, unless `BIBER_WASM` is set: a build's check never skips a test). */
function moduleFile(): string | null {
    const named = process.env['BIBER_WASM'];
    if (named !== undefined && named !== '') {
        if (!existsSync(named)) throw new Error(`BIBER_WASM names ${named}, which is not there`);
        return named;
    }
    const built = new URL('../target/wasm32-unknown-unknown/release/biber.wasm', import.meta.url);
    return existsSync(built) ? built.pathname : null;
}

const file = moduleFile();
const module = file === null ? null : new WebAssembly.Module(readFileSync(file));

/** A new session of the module, or null when there is no module. */
export const biber: (() => Biber) | null = module === null ? null : (): Biber => new Biber(module);

/** The bytes of the fixture `path`, under tests/fixtures. */
export function fixture(path: string): Uint8Array {
    return new Uint8Array(readFileSync(new URL(`fixtures/${path}`, import.meta.url)));
}
