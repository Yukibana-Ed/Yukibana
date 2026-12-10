# Course repository templates

A starter for each TypeScript project kind, as a teacher's course repository holds it: `yukibana.json` (with a hidden
test in `typescript-node`), `package.json` and its `package-lock.json`, `tsconfig.json`, the sources, public tests and
`ASSIGNMENT.md`. Each is an ordinary npm project: `npm ci`, then `npm start` (or `npm run dev` for the sketch),
`npm test` and `npm run check` work outside Yukibana too, on Node.js 24 or later.

| Folder | Kind | Runs with |
| --- | --- | --- |
| [typescript-node](typescript-node) | `typescript-node` | Node.js, which runs `.ts` files as they are (`node src/main.ts`); tests with `node --test` |
| [typescript-p5](typescript-p5) | `typescript-p5` | Vite and p5.js 2, in instance mode; the sketch's helpers tested with `node --test` |

Only syntax Node.js can erase is allowed (`erasableSyntaxOnly`: no `enum`, no `namespace`, no parameter properties),
and imports name the `.ts` file, so the same sources run in Node.js, in Vite and in the IDE's TypeScript service.

To offer one on the New project page it must become a GitHub template repository with the publishing workflow
(docs/cloud/github.md), and then an entry of `TEMPLATES` in `cloud/web/src/lib/templates.ts`.

The package versions were each published at least 14 days before they were chosen, as the workspace's
`minimumReleaseAge` asks: vite 8.3.8, p5 2.4.0, typescript 5.9.3 (the version the IDE's TypeScript service carries),
@types/node 24.19.2.
