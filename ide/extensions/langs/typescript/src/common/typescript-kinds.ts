/**
 * SPDX-License-Identifier: MIT
 */
import type { Kind } from '@yukibana/config';

/** The project kinds this extension runs: npm projects in TypeScript, on the Node.js it installs. */
export type TypeScriptKind = Extract<Kind, 'typescript-node' | 'typescript-p5'>;

/** Returns whether `kind`, a `yukibana.json`'s, is one of the {@link TypeScriptKind}s. */
export function isTypeScriptKind(kind: Kind | null | undefined): kind is TypeScriptKind {
    return kind === 'typescript-node' || kind === 'typescript-p5';
}
