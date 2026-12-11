# Yukibana Features <!-- omit from toc -->

This document lists most custom features implemented in Yukibana and where
their implementations are located.

<details>
<summary><strong>Table of Contents</strong></summary>

- [Configuration](#configuration)
- [Contribution disabling](#contribution-disabling)
- [Widgets cleanup](#widgets-cleanup)
- [Plugin tabs cleanup](#plugin-tabs-cleanup)
- [Toolbar setup](#toolbar-setup)
- [Initial layout definition](#initial-layout-definition)
- [Inline suggestions disabling](#inline-suggestions-disabling)
- [Squiggles disabling](#squiggles-disabling)
- [AI Chatbot disabling](#ai-chatbot-disabling)
- [Submission](#submission)
- [Readonly files](#readonly-files)
- [Assignment panel](#assignment-panel)
- [Cloud login and submission](#cloud-login-and-submission)
- [Open project via custom URI](#open-project-via-custom-uri)
- [Telemetry](#telemetry)
- [Notification cleanup](#notification-cleanup)
- [IDE updates](#ide-updates)
- [TypeScript projects](#typescript-projects)

</details>

## Configuration

Yukibana handles configuration by loading it from a file in the current workspace.
The configuration model is defined using [`zod`](https://zod.dev/) in [yukibana/src/common/yukibana-config.ts](../ide/extensions/yukibana/src/common/yukibana-config.ts).
It is loaded by the `ConfigProvider` which can be injected in other contributions
and services. `ConfigProvider` is defined in [yukibana/src/browser/config/config-provider.ts](../ide/extensions/yukibana/src/browser/config/config-provider.ts)
and makes use of Monaco's document model to load the file and track changes
for hot-reload.

## Contribution disabling

Some contributions from other extensions and plugins are completely disabled.
This is done using a `FilterContribution` in [yukibana/src/browser/yukibana-filter-contribution.ts](../ide/extensions/yukibana/src/browser/yukibana-filter-contribution.ts).

Currently only the terminal is fully disabled.

## Widgets cleanup

Some widgets are removed from the interface after initialization, such as
the terminal tab. This is done by `CleanupFrontendContribution` in [yukibana/src/browser/yukibana-cleanup-contribution.ts](../ide/extensions/yukibana/src/browser/yukibana-cleanup-contribution.ts).

## Plugin tabs cleanup

To unclutter the initial layout, plugin views are filtered upon registration.
This process happens in `YukibanaPluginViewRegistry` in [yukibana/src/browser/yukibana-plugin-view-registry.ts](../ide/extensions/yukibana/src/browser/yukibana-plugin-view-registry.ts).

Views and containers can thus be toggled through the configuration file.

## Toolbar setup

A custom toolbar is defined in [yukibana/src/browser/yukibana-toolbar-contributions.ts](../ide/extensions/yukibana/src/browser/yukibana-toolbar-contributions.ts).

## Initial layout definition

The initial layout for when a workspace is opened is controlled by `YukibanaLayoutContribution`
in [yukibana/src/browser/yukibana-layout-contribution.ts](../ide/extensions/yukibana/src/browser/yukibana-layout-contribution.ts).

Additionally, we define a custom layout restorer to always start with
the configured initial layout. When initialized, the module also rebinds layout
initialization methods defined by other extensions to prevent them from adding and
opening tabs.

The default tabs added to the sidebars are configurable throught the config file
thanks to `TOGGLEABLE_WIDGETS` which maps frontend contributions
to configuration keys.

## Inline suggestions disabling

Inline suggestions are toggled by conditionally dropping completion item provider
registration requests, in [yukibana/src/browser/languages/suggestions-provider.ts](../ide/extensions/yukibana/src/browser/languages/suggestions-provider.ts).

> [!NOTE]
> This could be improved by wrapping the providers methods instead to allow
> hot-reloading by checking the configuration lazily only when completion is requested.

## Squiggles disabling

To disable "squiggles", i.e. problem markers, we rebind the `ProblemManager` service
to our own, which can be toggled to clear all markers depending on the configuration.
This custom service is defined in [yukibana/src/browser/yukibana-problem-manager.ts](../ide/extensions/yukibana/src/browser/yukibana-problem-manager.ts)

## AI Chatbot disabling

AI features can be completely toggled by `YukibanaAIIdeActivationService` in [yukibana/src/browser/yukibana-ai-ide-activation-service.ts](../ide/extensions/yukibana/src/browser/yukibana-ai-ide-activation-service.ts)
which rebinds the default implementation to override the user's setting with
the config's value.

## Submission

To submit an assignment, we implement both a frontend contribution
to provide a command, and a backend contribution to perform the actual
file processing and upload.

This is implemented in a dedicated `yukibana-submission` extension.
The frontend contribution is defined in [yukibana-submission/src/browser/submission-frontend-contribution.ts](../ide/extensions/yukibana-submission/src/browser/submission-frontend-contribution.ts).
The backend service is defined in [yukibana-submission/src/node/submission-service.ts](../ide/extensions/yukibana-submission/src/node/submission-service.ts).

The two communicate through JSON-Rpc, as set up in [yukibana-submission/src/node/submission-backend-module.ts](../ide/extensions/yukibana-submission/src/node/submission-backend-module.ts)
and [yukibana-submission/src/browser/submission-frontend-module.ts](../ide/extensions/yukibana-submission/src/browser/submission-frontend-module.ts).

Additionally, translations for the action and feedback message are provided by
a `LocalizationContribution` in [yukibana-submission/src/node/submission-localization-contribution.ts](../ide/extensions/yukibana-submission/src/node/submission-localization-contribution.ts).
Translations are defined in [yukibana-submission/i18n/](../ide/extensions/yukibana-submission/i18n/).

The extension defines a simple `FileSubmissionTarget` interface in [yukibana-submission/src/common/submission-target.ts](../ide/extensions/yukibana-submission/src/common/submission-target.ts).

This lets other extensions (such as `yukibana-cloud`) define their own submission
targets and register them as contributions. Then a setting in the config file
lets the teacher select how the assignment should be submitted (e.g. via the cloud
registry, a GitHub repository, a file sent by mail or uploaded on Moodle).

## Readonly files

Some files can be configured to open in readonly mode. This feature is purely UX
because as long as the files are on the student's device, they will be able
to modify them. A hard check shall be implemented in the backend to verify
that submitted files respect this parameter.

For this feature, we implement a custom `YukibanaRemoteFileSystemProvider` in [yukibana/src/browser/yukibana-remote-file-system-provider.ts](../ide/extensions/yukibana/src/browser/yukibana-remote-file-system-provider.ts)
and rebind the default `RemoteFileSystemProvider`. Our custom provider prepends
file accesses with a check to see whether the files are defined as readonly.

## Assignment panel

A default markdown assignment description can be automatically shown through
the assignment panel. This widget is implemented in [ide/extensions/yukibana/src/browser/assignment/assignment-pane-widget.ts](../ide/extensions/yukibana/src/browser/assignment/assignment-pane-widget.ts).

A simple `AssignmentResolver` provides a dynamic URI to the assignment file,
in [ide/extensions/yukibana/src/browser/assignment/assignment-resolver.ts](../ide/extensions/yukibana/src/browser/assignment/assignment-resolver.ts).

## Cloud login and submission

The `yukibana-cloud` extension implements a bridge with the cloud registry.
It adds commands to log in and out of the registry, and registers
a `FileSubmissionTarget` in [yukibana-cloud/src/browser/cloud-submission-target.ts](../ide/extensions/yukibana-cloud/src/browser/cloud-submission-target.ts)
(see [Submission](#submission)).

## Open project via custom URI

A custom URI handler is implemented in [yukibana-cloud/src/browser/yukibana-url-handler.ts](../ide/extensions/yukibana-cloud/src/browser/yukibana-url-handler.ts).

It handles `yukibana://` URIs, and more specifically, those of the form `yukibana://project/open?id=<project-uuid>`.
When such an URI is opened, the user is asked to choose a destination directory.
Then the starter archive is fetched from the registry and extracted. Finally,
the project is opened in the current or a new window, as chosen by the user.

## Telemetry

A standalone `yukibana-telemetry` extension provides a dedicated
telemetry sink in [yukibana-telemetry/src/node/yukibana-telemetry-sink.ts](../ide/extensions/yukibana-telemetry/src/node/yukibana-telemetry-sink.ts).

It collects telemetry report sent to topics starting with `yukibana/`,
batches them (count and timeout limits), and sends them to a server. At the moment,
the server's address is hardcoded to a localhost endpoint.

Examples of telemetry reporting can be found in [yukibana-cloud/src/browser/yukibana-url-handler.ts](../ide/extensions/yukibana-cloud/src/browser/yukibana-url-handler.ts)
and [yukibana-submission/src/browser/submission-frontend-contribution.ts](../ide/extensions/yukibana-submission/src/browser/submission-frontend-contribution.ts).

## Notification cleanup

To ignore specific notifications, we may not always be able to disable them
at the root (in the emitter), because they may come from external extensions.

Instead, we rebind the `MessageService` to a custom implementation in [yukibana/src/browser/yukibana-message-service.ts](../ide/extensions/yukibana/src/browser/yukibana-message-service.ts).
This custom service can ignore notifications and auto-select actions
without showing the choices to the user.

## IDE updates

The installed IDE keeps itself up to date, from the extension in [yukibana-updater](../ide/extensions/yukibana-updater).
In Electron's main process, [updater-main-service.ts](../ide/extensions/yukibana-updater/src/electron-main/updater-main-service.ts)
checks 30 seconds after start and every 6 hours. On Windows (the one-click, per-user NSIS install) and in a Linux
AppImage, electron-updater downloads a newer release in the background, only the blocks that changed when the installed
version's blockmap is in its release, and installs it when the app quits. The app never restarts by itself: once an
update is downloaded, the status bar shows "Restart to update to X.Y.Z", which closes the windows the usual way (so
unsaved changes are asked about) and starts the new version. On macOS, whose unsigned app cannot install updates, and
from a Linux .deb, it only checks, and the status bar offers the new release's download page.

The releases are the GitHub releases `ide-v<version>` that [release.yml](../.github/workflows/release.yml) publishes,
as `publish` in [electron-builder.yml](../ide/electron/electron-builder.yml) tells the packaged app. A development build
(`0.0.0-dev`) or an app that is not packaged never checks. `YUKIBANA_UPDATE_FEED`, set to the URL of a folder holding a
`latest.yml` (or `latest-linux.yml`) and the files it lists, replaces the GitHub releases, to try an update locally.
The command palette has **Yukibana: Check for IDE Updates**.

## TypeScript projects

A project whose `yukibana.json` says `"kind": "typescript-node"` (a program run by Node.js) or `"kind":
"typescript-web"` (a page served by Vite into the Preview, a p5.js sketch in the starter) works with nothing installed on
the student's machine. The extension is [langs/typescript](../ide/extensions/langs/typescript);
[templates](../templates) has a starter of each kind.

- **Editing** is VS Code's own TypeScript service (`vscode.typescript-language-features`, a built-in plugin), which
  carries its own TypeScript (5.9): diagnostics, completion, hover, go to definition, rename and the rest, as the
  project's `tsconfig.json` says. The types of the project's packages (`@types/node`, p5.js's own) arrive with its
  `node_modules`, and the TypeScript server is restarted once they are installed.
- **Node.js** is installed once, the first time a TypeScript project opens: the release pinned in
  [node-distribution.ts](../ide/extensions/langs/typescript/src/common/node-distribution.ts) (24.22.1, the same as the
  repository's own), downloaded from nodejs.org through the IDE's proxy settings, refused unless its SHA-256 is the one
  written there, unpacked with the system's `tar` and moved into `~/.yukibana/toolchains/` in one rename
  ([node-installer.ts](../ide/extensions/langs/typescript/src/node/node-installer.ts)); what is left of an install
  deleted halfway is replaced. `YUKIBANA_TOOLCHAINS_DIR` names another folder: a lab can install once for every
  account, CI can cache it. About 30 MB, a few seconds. An IDE update that pins a newer release installs it beside the
  old one, and the old one is removed once no IDE sharing the folder has used it for 30 days
  ([toolchain-cleanup.ts](../ide/extensions/langs/typescript/src/node/toolchain-cleanup.ts)). Its folder is first on the `PATH` the IDE's terminals, tasks
  and debuggers inherit, so `node`, `npm` and `npx` typed in a terminal, the npm scripts VS Code's npm support runs from
  `package.json`, and a `.vscode/launch.json` configuration find this release, as on a machine where it is installed;
  a shell whose own startup files put another Node.js first (nvm, Homebrew) finds that one in its terminals, as in VS
  Code. What the IDE runs itself (Run, Run Tests, npm) is given the `PATH` and always gets this release.
- **Packages** are installed with that Node.js's npm when the project opens and before every Run or Test: `npm ci`
  from `package-lock.json` (then `npm install`, which updates the lockfile, when `package.json` asks for packages the
  lockfile does not have), or `npm install` without one; skipped when `node_modules/.yukibana-install` says they were
  installed from the same `package.json`, lockfile and Node.js
  ([npm-install.ts](../ide/extensions/langs/typescript/src/node/npm-install.ts)). A progress notification shows only
  while something is installed. npm's output is in the **Node.js** output channel; a failure says why and offers Retry.
  No archive carries `node_modules`.
- **Run** (the toolbar's ▷) is a debug session of js-debug (a built-in plugin) with the installed `node`, in a
  terminal, so a program reads what the student types and breakpoints in `.ts` files stop: Node.js runs TypeScript by
  replacing the types with spaces, so no build and no source map is needed. The session ends with its program, so the
  next Run starts at once in the same terminal. **Run Tests** (the beaker) is a task, in a terminal of its own, without
  the debugger: Node.js runs test files one at a time when an inspector is attached, and js-debug's bootloader reports
  an error in the test runner's own process. A test is debugged as an npm script is in VS Code: Debug, the code lens
  above the `scripts` of `package.json`, asks which script, `test` among them. Both are in the command palette too. The buttons are toolbar contributions drawn only
  in a TypeScript project, which also hides Metals' Run there. Ctrl+Enter is the editor's, as in VS Code.
- **A page** (`typescript-web`) is served by the project's own Vite, with its own `vite.config`, on 127.0.0.1, through a
  launcher that adds one plugin: the page's console (every level, uncaught errors and rejections) goes over Vite's
  socket to the **Page** output channel ([page-server.ts](../ide/extensions/langs/typescript/src/node/page-server.ts)).
  The **Preview**, on the right, shows the page in a frame, reloaded by Vite as files are saved, with Reload, Stop and
  Open in browser. Stop stops the server, as do closing the Preview and closing the window; Run starts it again. The page's address is the backend's
  127.0.0.1, so the Preview works where the browser and the backend share a machine (the desktop app, the browser app
  in development), not with a backend elsewhere.

### What a template says, and the IDE reads

What runs is the project's to say, in the files its tools already read, so a template of either kind (a server, a
command-line game, a three.js scene, tests with Vitest) needs no change to the IDE:

| What | Where | When the template says nothing |
| --- | --- | --- |
| What Run starts (`typescript-node`) | `package.json` `scripts.start`, run as `npm start` would | `node <main>`: `main` of `package.json`, else `src/main.ts` |
| What Run Tests starts | `package.json` `scripts.test`, run as `npm test` would | `node --test`, which finds `*.test.ts` and the like |
| How the page is served (`typescript-web`) | `vite.config.*`: `root`, plugins, `publicDir`, … | `index.html` at the root |
| How the editor checks | `tsconfig.json` | the TypeScript service's defaults |
| More launches (a test file, a port) | `.vscode/launch.json`, `node` configurations | none |
| What the student may change, sees, opens | `yukibana.json` (`readOnly`, `hidden`, `openFiles`, …) | [yukibana-json.md](cloud/yukibana-json.md) |

`npm start` runs under the debugger, in every process it starts, so a breakpoint stops in a server it starts too. The test command must find hidden tests by a pattern, never by name (`yukibana
build` refuses a `package.json` that names a hidden path). The kind decides only where Run shows the result: a
terminal, or the Preview.
