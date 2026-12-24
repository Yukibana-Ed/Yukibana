/**
 * SPDX-License-Identifier: MIT
 */

/**
 * The version of an IDE that is not a release: `ide/electron/package.json` and `ide/browser/package.json` say it in the
 * repository, and the release workflow writes the real version over it. The same as the updater's `UNRELEASED`.
 */
export const UNRELEASED_VERSION = '0.0.0-dev';

/**
 * The environment variables a development build of the IDE reads, and a release build ignores:
 * - `YUKIBANA_EXAM_SETTINGS`: a file of exam settings (contract 1 of `docs/exams/design.md`) read in place of the
 *   registry's answer, so the exam mode and live telemetry can be built and tried before the registry serves them;
 * - `YUKIBANA_REGISTRY`: the registry to log in to and ask, such as the local one, `http://localhost:5173`, in place of
 *   the production one.
 *
 * Ignored in a release, so that nobody can be talked into starting their exam IDE with settings or a registry of
 * someone else's choosing.
 */
export type DevOverride = 'YUKIBANA_EXAM_SETTINGS' | 'YUKIBANA_REGISTRY';

/**
 * Returns the value of `name` in `env`, trimmed, when `appVersion` is {@link UNRELEASED_VERSION}; `undefined` when the
 * variable is unset or blank, and always in a release.
 */
export function devOverride(env: Readonly<Record<string, string | undefined>>, name: DevOverride, appVersion: string | undefined): string | undefined {
    if (appVersion !== UNRELEASED_VERSION) {
        return undefined;
    }
    const value = env[name]?.trim();
    return value ? value : undefined;
}

/** The injection key of the registry's URL in the backend: the production one, or `YUKIBANA_REGISTRY` in development. */
export const RegistryUrl = Symbol('RegistryUrl');
/** The injection key of the path `YUKIBANA_EXAM_SETTINGS` names in development, or `undefined`. */
export const ExamSettingsOverride = Symbol('ExamSettingsOverride');
