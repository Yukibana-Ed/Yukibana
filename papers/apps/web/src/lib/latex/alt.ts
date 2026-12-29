/** Alternative text of LaTeX figures: what a screen reader says for an image or a drawing. It is kept in the source, in
 *  the options `alt` and `artifact` (decorative) of `\includegraphics` and `tikzpicture`. LaTeX defines both, and
 *  without tagging they change nothing on the page. Found by a scan of the text, as in `navigate.ts`. */
import { code } from './navigate.ts';

export interface Figure {
    /** Offsets (UTF-16) of the command, from its backslash to the end of its last argument read here. */
    readonly start: number;
    readonly end: number;
    /** Whether it says what a screen reader reads: an `alt` that is not empty, or `artifact`. */
    readonly described: boolean;
}

/** An insertion into the text, and where the caret belongs after it, both as offsets. */
export interface Insertion {
    readonly at: number;
    readonly text: string;
    readonly caret: number;
}

interface Found extends Figure {
    /** Where its options go: inside the brackets it has, or right after the command when it has none. */
    readonly options: { readonly from: number; readonly to: number } | null;
    readonly after: number;
    /** The value of an empty `alt`, to be filled in. */
    readonly empty: { readonly at: number; readonly braced: boolean } | null;
}

/** With beamer's overlay (`\includegraphics<2->`), after which the options come. */
const FIGURE = /\\includegraphics(?![A-Za-z@])\*?(?:\s*<[^<>\n]*>)?|\\begin\s*\{tikzpicture\}/g;

/** The offset after the group that opens at `from` with `[` or `{`, or null if it does not close. A `]` in braces
 *  does not close a `[`. */
function closing(text: string, from: number): number | null {
    const bracket = text[from] === '[';
    let depth = 0;
    for (let i = from; i < text.length; i++) {
        const c = text[i];
        if (c === '\\') i++;
        else if (c === '{') depth++;
        else if (c === '}') {
            depth--;
            if (depth < 0) return null;
            if (depth === 0 && !bracket) return i + 1;
        } else if (c === ']' && bracket && depth === 0) return i + 1;
    }
    return null;
}

/** The items of an option list `text[from, to)`, split at the commas outside braces, with their offsets. */
function* options(text: string, from: number, to: number): Iterable<{ key: string; value: string | null; valueAt: number }> {
    let start = from;
    let depth = 0;
    for (let i = from; i <= to; i++) {
        const c = text[i];
        if (i < to) {
            if (c === '\\') i++;
            else if (c === '{') depth++;
            else if (c === '}') depth--;
            if (c !== ',' || depth !== 0) continue;
        }
        const item = text.slice(start, Math.min(i, to));
        const eq = item.indexOf('=');
        yield { key: (eq < 0 ? item : item.slice(0, eq)).trim(), value: eq < 0 ? null : item.slice(eq + 1).trim(), valueAt: start + eq + 1 };
        start = i + 1;
    }
}

function find(text: string): Found[] {
    const source = code(text);
    const found: Found[] = [];
    for (const m of source.matchAll(FIGURE)) {
        const after = m.index + m[0].length;
        const next = (at: number): number => at + (/^[ \t]*\n?[ \t]*/.exec(source.slice(at, at + 200))?.[0].length ?? 0);
        const open = next(after);
        const close = source[open] === '[' ? closing(source, open) : null;
        // An option list that does not close is still being typed: there is no safe place to write in.
        if (source[open] === '[' && close === null) continue;
        let described = false;
        let empty: Found['empty'] = null;
        if (close !== null) {
            for (const o of options(source, open + 1, close - 1)) {
                if (o.key === 'artifact') described ||= o.value === null || o.value.toLowerCase() === 'true';
                if (o.key !== 'alt') continue;
                const value = o.value ?? '';
                if (/[^\s{}]/.test(value)) described = true;
                else if (o.value !== null) empty = { at: value.startsWith('{') ? source.indexOf('{', o.valueAt) + 1 : o.valueAt, braced: value.startsWith('{') };
            }
        }
        let end = close ?? after;
        if (m[0].startsWith('\\includegraphics')) {
            const file = next(end);
            if (source[file] !== '{') continue;
            end = closing(source, file) ?? end;
        }
        found.push({ start: m.index, end, described, options: close === null ? null : { from: open + 1, to: close - 1 }, after, empty });
    }
    return found;
}

/** The figures of a LaTeX file, in order: its `\includegraphics` and `tikzpicture`s outside comments and verbatim
 *  text. One whose options do not close yet is left out. */
export function figures(text: string): readonly Figure[] {
    return find(text).map(({ start, end, described }) => ({ start, end, described }));
}

/** The figure of `text` that `offset` is in, if it is not described yet. */
export function undescribedAt(text: string, offset: number): Figure | null {
    return figures(text).find(f => !f.described && f.start <= offset && offset <= f.end) ?? null;
}

/** The insertion that gives the figure starting at `start` an `alt` to write in, with the caret in its braces, or
 *  marks it decorative. Null when no undescribed figure starts there. */
export function describe(text: string, start: number, how: 'alt' | 'artifact'): Insertion | null {
    const figure = find(text).find(f => f.start === start && !f.described);
    if (figure === undefined) return null;
    if (how === 'alt' && figure.empty !== null) {
        const { at, braced } = figure.empty;
        return braced ? { at, text: '', caret: at } : { at, text: '{}', caret: at + 1 };
    }
    const option = how === 'alt' ? 'alt={}' : 'artifact';
    const { options: list } = figure;
    // First in the list: before it nothing can be a comment or a trailing comma.
    const written = list === null ? `[${option}]` : text.slice(list.from, list.to).trim() === '' ? option : `${option}, `;
    const at = list?.from ?? figure.after;
    return { at, text: written, caret: at + written.indexOf(option) + option.length - (how === 'alt' ? 1 : 0) };
}
