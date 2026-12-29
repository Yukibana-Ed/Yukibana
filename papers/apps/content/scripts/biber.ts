// biber's side of the content origin's assets: its WebAssembly module (packages/biber), built from source.
//
//   node scripts/biber.ts stage <out> <biber.wasm>   the module, brotli-compressed, laid out as the bucket's key under
//                                                    <out>; refused unless packages/biber's version is BIBER_BUILD
//   node scripts/biber.ts dev <biber.wasm> [dir]     the module for the dev server, which serves <dir>/biber (default
//                                                    .engine) at /engine/biber
//
// .github/workflows/papers-assets.yml builds the module (cargo, packages/biber's pinned Rust), runs `stage` and uploads
// <out> without replacing what is there: a build's module never changes, so a change to biber is a new version.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';
import { BIBER_BUILD, BIBER_MODULE, biberAssetKey } from '../src/lib/biber-assets.ts';

const here = dirname(fileURLToPath(import.meta.url));

/** The version of packages/biber. */
function version(): string {
    const pkg: unknown = JSON.parse(readFileSync(join(here, '..', '..', '..', 'packages', 'biber', 'package.json'), 'utf8'));
    if (typeof pkg !== 'object' || pkg === null || !('version' in pkg) || typeof pkg.version !== 'string') throw new Error('packages/biber has no version');
    return pkg.version;
}

function stage(out: string, wasm: string): void {
    if (version() !== BIBER_BUILD) throw new Error(`packages/biber is ${version()}, but the origin serves ${BIBER_BUILD}: name the new version in src/lib/biber-assets.ts`);
    const bytes = readFileSync(wasm);
    if (!WebAssembly.validate(bytes)) throw new Error(`${wasm} is not a WebAssembly module`);
    const key = biberAssetKey(BIBER_MODULE);
    if (key === null) throw new Error('no key');
    const file = join(out, key);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } }));
    console.log(`${key}: ${bytes.length} bytes, ${readFileSync(file).length} compressed`);
}

function dev(wasm: string, dir: string): void {
    mkdirSync(join(dir, 'biber'), { recursive: true });
    copyFileSync(wasm, join(dir, 'biber', BIBER_MODULE));
    console.log(`biber is in ${join(dir, 'biber')}`);
}

const [command, a, b] = process.argv.slice(2);
if (command === 'stage' && a !== undefined && b !== undefined) stage(a, b);
else if (command === 'dev' && a !== undefined) dev(a, b ?? join(here, '..', '.engine'));
else {
    console.error('usage: node scripts/biber.ts stage <out> <biber.wasm> | dev <biber.wasm> [dir]');
    process.exit(2);
}
