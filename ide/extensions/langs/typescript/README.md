# TypeScript projects

Makes the `typescript-node` and `typescript-p5` project kinds work in the IDE with nothing installed beforehand:
Node.js and the project's packages are installed when the project opens, Run and Run Tests run it under js-debug, and
a p5.js sketch is shown in a Preview with its console in an output channel. What it does, and why, is in
[docs/features.md](../../../../docs/features.md#typescript-projects).

- `src/common`: the pinned Node.js release and its checksums, the kinds, and the RPC protocol.
- `src/node`: the backend. Installs Node.js and packages (shared by every window), and serves sketches (per window).
- `src/browser`: the frontend. Prepares the project when it opens; the commands, toolbar buttons and Preview.

`pnpm --filter @yukibana/ide-typescript-lang-ext test` runs the unit tests; `ide/e2e/e2e/typescript.test.ts` installs
Node.js and runs a program in the built app (set `YUKIBANA_TOOLCHAINS_DIR` to keep the download between runs).
