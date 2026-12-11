-- Two project kinds for TypeScript: `typescript-node`, a program run by Node.js, and `typescript-web`, a web page (a
-- p5.js sketch, say) served to the browser by Vite. Both are npm projects: the IDE installs Node.js itself and the
-- project's packages from its lockfile, and no archive carries `node_modules` (@yukibana/config's `buildOutput`).
--
-- Adding a value to an enum is the only change: no row changes. The new values go after the last, in the order
-- @yukibana/config's `KINDS` lists them, which is the order the New project form offers. Postgres refuses a new value's
-- use in the transaction that adds it, and nothing here uses it.

set local lock_timeout = '10s';
set local statement_timeout = '5min';

alter type app.project_kind add value 'typescript-node' after 'scala-sbt';
alter type app.project_kind add value 'typescript-web' after 'typescript-node';
