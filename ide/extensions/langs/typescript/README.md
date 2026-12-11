# TypeScript projects

Makes the `typescript-node` and `typescript-web` project kinds work in the IDE with nothing installed beforehand:
Node.js and the project's packages are installed when the project opens, Run and Run Tests run what the project's
`package.json` says under js-debug, and a page (a p5.js sketch, or any other) is served by the project's Vite into a
Preview with its console in an output channel. Nothing in it knows a template: what runs is read from `package.json`,
`vite.config` and `tsconfig.json` ([what a template says](../../../../docs/features.md#what-a-template-says-and-the-ide-reads)).
What it does, and why, is in [docs/features.md](../../../../docs/features.md#typescript-projects).

- `src/common`: the pinned Node.js release and its checksums, the kinds, and the RPC protocol.
- `src/node`: the backend. Installs Node.js and packages (shared by every window), puts Node.js on the `PATH` of the
  IDE's terminals and debuggers, and serves pages (per window).
- `src/browser`: the frontend. Prepares the project when it opens; the commands, toolbar buttons and Preview.

`pnpm --filter @yukibana/ide-typescript-lang-ext test` runs the unit tests; `ide/e2e/e2e/typescript.test.ts` installs
Node.js and the project's packages in the built app, checks the TypeScript service (an error, hover, completion, go to
definition), and runs the program and the tests (set `YUKIBANA_TOOLCHAINS_DIR` to keep the download between runs).
