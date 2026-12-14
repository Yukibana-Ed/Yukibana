# Working in this repository

Three products, each still a workspace of its own (docs/platform/plan.md, "Repository layout" and "Workspaces"):

- **Yukibana** (the IDE, the cloud, the CLI and their packages): `cloud/`, `ide/`, `packages/`, `action/`, the root pnpm
  workspace. `CONTRIBUTING.md` says how to set it up; `docs/cloud/README.md` how the cloud runs.
- **Papers**: `papers/`, its own pnpm workspace and catalog. Its guidance is `papers/CLAUDE.md`, and its README
  `papers/README.md`; run its commands in `papers/`.
- **Light**: `light/`, its own pnpm workspace (`sharedWorkspaceLockfile: false`, one lockfile per pack). How it is built,
  run, tested and deployed is `light/README.md`; install with `pnpm install` in `light/`, and check with
  `pnpm run check` and `pnpm run test:unit` in `light/app`.

The root's tools (oxfmt, oxlint, the typecheck, Vitest) leave `papers/` and `light/` alone: each formats with its own
configuration (tabs in `light/`) until a code move touches it.

## CI and deploys

- `ci-ok` (`.github/workflows/ci.yml`) is the one required check. Its plan (`.github/scripts/plan.mts`) decides what a
  change touches, and it calls `papers-ci.yml` and `light-ci.yml` when Papers or Light is touched.
- Papers' workflows are `.github/workflows/papers-*.yml`, run in `papers/`; Light's are `light-*.yml`, with the actions
  `.github/actions/once` and `light-swift-toolchain`, and `light/scripts/test-workflows.mjs` checks them.
- Deploys only from CI, from `main`.
- `scripts/import-monorepo.sh` is how Papers and Light were imported, with their history (phase 1 of the plan).
