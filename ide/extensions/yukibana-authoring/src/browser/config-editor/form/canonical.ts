/**
 * SPDX-License-Identifier: MIT
 */
import { SCHEMA_VERSION, TEACHER_SCHEMA_URL } from '@yukibana/config';
import * as jsoncParser from 'jsonc-parser';

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Formatting that matches `text`: its first indented line's indentation (two spaces in a file with none) and line ends */
export function formattingFor(text: string): jsoncParser.FormattingOptions {
    const indent = /^([ \t]+)\S/m.exec(text)?.[1] ?? '  ';
    return {
        tabSize: indent.startsWith('\t') ? 1 : indent.length,
        insertSpaces: !indent.startsWith('\t'),
        eol: text.includes('\r\n') ? '\r\n' : '\n',
        insertFinalNewline: true,
    };
}

/**
 * Returns `text` with `$schema` and `version` added at the top when it leaves them out: the editor
 * sets them, so the file names the schema an editor checks it with and the format it is written in.
 * Nothing else is added: a setting the teacher leaves out keeps its default, which the CLI, the
 * build and the IDE apply when they read the file. The rest stays as written; a file that has
 * both comes back unchanged.
 *
 * Returns undefined when `text` isn't a JSON object (syntax errors, comments): the file is then
 * saved as it is, as a text file would be.
 */
export function addSchemaAndVersion(text: string): string | undefined {
    const errors: jsoncParser.ParseError[] = [];
    const raw: unknown = jsoncParser.parse(text, errors, { disallowComments: true, allowTrailingComma: false });
    if (errors.length > 0 || !isObject(raw)) {
        return undefined;
    }
    const formattingOptions = formattingFor(text);
    let out = text;
    if (raw.$schema === undefined) {
        out = jsoncParser.applyEdits(out, jsoncParser.modify(out, ['$schema'], TEACHER_SCHEMA_URL, { formattingOptions, getInsertionIndex: () => 0 }));
    }
    if (raw.version === undefined) {
        out = jsoncParser.applyEdits(
            out,
            // right after `$schema`
            jsoncParser.modify(out, ['version'], SCHEMA_VERSION, { formattingOptions, getInsertionIndex: keys => keys.indexOf('$schema') + 1 }),
        );
    }
    if (out !== text && !out.endsWith(formattingOptions.eol ?? '\n')) {
        out += formattingOptions.eol;
    }
    return out;
}
