// node scripts/wasm-smoke.mjs <biber.wasm> <dir> <expected.bbl>: run biber.wasm
// through its C ABI on <dir>/main.bcf (with every .bib in <dir>) twice in one
// session and check both .bbl outputs equal <expected.bbl>.
import { readFileSync, readdirSync } from 'node:fs';

const [wasmPath, dir, expectedPath] = process.argv.slice(2);
const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {});
const x = instance.exports;
const enc = new TextEncoder();

function put(bytes) {
    const p = x.biber_alloc(bytes.length);
    new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes);
    return [p, bytes.length];
}

function out(fn, s) {
    const lenp = x.biber_alloc(4);
    const p = fn(s, lenp);
    const len = new DataView(x.memory.buffer).getUint32(lenp, true);
    x.biber_free(lenp, 4);
    return new Uint8Array(x.memory.buffer, p, len).slice();
}

const s = x.biber_session_new();
for (const f of readdirSync(dir).filter((f) => f.endsWith('.bib') || f === 'main.bcf')) {
    const [np, nl] = put(enc.encode(f));
    const [dp, dl] = put(readFileSync(`${dir}/${f}`));
    x.biber_set_file(s, np, nl, dp, dl);
    x.biber_free(np, nl);
    x.biber_free(dp, dl);
}
const expected = readFileSync(expectedPath);
for (let i = 0; i < 2; i++) {
    const [np, nl] = put(enc.encode('main.bcf'));
    const t = performance.now();
    const code = x.biber_run(s, np, nl);
    const ms = performance.now() - t;
    x.biber_free(np, nl);
    const bbl = out(x.biber_bbl, s);
    const same = Buffer.compare(Buffer.from(bbl), expected) === 0;
    console.log(`run ${i + 1}: exit ${code}, ${ms.toFixed(1)} ms, bbl ${same ? 'identical' : 'DIFFERENT'}`);
    if (!same) process.exitCode = 1;
}
x.biber_session_free(s);
