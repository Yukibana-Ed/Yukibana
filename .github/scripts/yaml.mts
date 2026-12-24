// A reader of the subset of YAML that the workflows use, so that a check of them (import-check.mts) runs with nothing
// installed: CI's plan job installs no package. Ported from light/scripts/test-workflows.mjs's readYaml, with `{}`.

/** A value read from YAML: a scalar, a sequence or a mapping. */
export type Yaml = string | number | boolean | null | Yaml[] | { [key: string]: Yaml };

/** Returns `value` iff it is a mapping, else undefined. */
export function mapping(value: Yaml | undefined): { [key: string]: Yaml } | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
}

interface Line {
    readonly n: number;
    raw: string;
    indent?: number;
}

/**
 * Returns the value of the YAML `text`: block mappings and sequences (an item may open a mapping, `- name: x`), plain,
 * single- and double-quoted scalars, flow sequences of plain scalars (`[a, b]`), the empty flow mapping `{}`, literal
 * and folded block scalars (`|`, `|-`, `>`, `>-`), and comments. Plain `true`, `false`, `null` and integers become
 * those values, as YAML 1.2 reads them; everything else stays a string.
 *
 * Throws an Error naming the line for anything else (anchors, tags, other flow mappings, multi-line plain scalars, tabs
 * in indentation, a key twice): a construct read wrongly would silently change what a check looks at.
 */
export function readYaml(text: string): Yaml {
    const lines: Line[] = text.split('\n').map((raw, i) => ({ n: i + 1, raw }));
    let at = 0;
    const fail = (line: Line, why: string): never => {
        throw new Error(`line ${line.n}: ${why}: ${line.raw.trim()}`);
    };
    const indentOf = (raw: string) => raw.length - raw.trimStart().length;
    const significant = (raw: string) => raw.trim() !== '' && !raw.trimStart().startsWith('#');
    const peek = (): (Line & { indent: number; text: string }) | undefined => {
        while (at < lines.length && !significant(lines[at]?.raw ?? '')) {
            at++;
        }
        const line = lines[at];
        if (line === undefined) {
            return undefined;
        }
        if (/^ *\t/.test(line.raw)) {
            fail(line, 'a tab in the indentation');
        }
        return { ...line, indent: line.indent ?? indentOf(line.raw), text: line.raw.slice(indentOf(line.raw)) };
    };

    const scalar = (line: Line, source: string): Yaml => {
        const s = source.trim();
        if (s.startsWith('"')) {
            const m = /^("(?:[^"\\]|\\.)*")\s*(#.*)?$/.exec(s);
            const value: unknown = m === null ? undefined : JSON.parse(m[1] ?? '""');
            return typeof value === 'string' ? value : fail(line, 'an unterminated or trailing double-quoted scalar');
        }
        if (s.startsWith("'")) {
            const m = /^'((?:[^']|'')*)'\s*(#.*)?$/.exec(s);
            return m === null ? fail(line, 'an unterminated or trailing single-quoted scalar') : (m[1] ?? '').replaceAll("''", "'");
        }
        if (s.startsWith('[')) {
            const m = /^\[([^\]{}[]*)\]\s*(#.*)?$/.exec(s);
            if (m === null) {
                return fail(line, 'a flow sequence of more than plain scalars');
            }
            const items = m[1] ?? '';
            return items.trim() === '' ? [] : items.split(',').map(item => scalar(line, item));
        }
        if (/^\{\s*\}\s*(#.*)?$/.test(s)) {
            return {};
        }
        if (/^[&*!{|>]/.test(s)) {
            fail(line, 'an anchor, alias, tag or flow mapping');
        }
        const plain = s.replace(/\s+#.*$/, '');
        if (plain === 'true' || plain === 'false') {
            return plain === 'true';
        }
        if (plain === 'null' || plain === '~' || plain === '') {
            return null;
        }
        return /^-?(0|[1-9][0-9]*)$/.test(plain) ? Number(plain) : plain;
    };

    const blockScalar = (line: Line, header: string, parent: number): string => {
        const m = /^([|>])([-+]?)\s*(#.*)?$/.exec(header);
        if (m === null) {
            return fail(line, 'a block scalar header with an explicit indentation');
        }
        const body: string[] = [];
        let indent: number | undefined;
        for (let l = lines[at]; l !== undefined; l = lines[at]) {
            if (l.raw.trim() === '') {
                body.push('');
                at++;
                continue;
            }
            const i = indentOf(l.raw);
            if (i <= parent) {
                break;
            }
            indent ??= i;
            if (i < indent) {
                fail(l, 'a block scalar line indented less than its first');
            }
            body.push(l.raw.slice(indent));
            at++;
        }
        while (body.length > 0 && body.at(-1) === '') {
            body.pop();
        }
        let value = '';
        if (m[1] === '|') {
            value = body.join('\n');
        } else {
            for (const [i, l] of body.entries()) {
                value = i === 0 ? l : l === '' ? `${value}\n` : value.endsWith('\n') ? value + l : `${value} ${l}`;
            }
        }
        return m[2] === '-' || body.length === 0 ? value : `${value}\n`;
    };

    const valueAfter = (line: Line, rest: string, indent: number): Yaml => {
        const r = rest.trim();
        if (r.startsWith('|') || r.startsWith('>')) {
            return blockScalar(line, r, indent);
        }
        const next = () => peek();
        if (r !== '' && !r.startsWith('#')) {
            const n = next();
            if (n !== undefined && n.indent > indent) {
                fail(n, 'a multi-line plain scalar or a value after a key with one');
            }
            return scalar(line, r);
        }
        const n = next();
        return n === undefined || n.indent <= indent ? null : readBlock(n.indent);
    };

    const KEY = /^((?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"-][^:#]*?|-[^\s:#][^:#]*?)):(?:\s+(.*))?$/;

    const readMapping = (indent: number): { [key: string]: Yaml } => {
        const map: { [key: string]: Yaml } = {};
        for (let line = peek(); line !== undefined && line.indent === indent; line = peek()) {
            if (line.text === '-' || line.text.startsWith('- ')) {
                fail(line, 'a sequence item where a key was expected');
            }
            const m = KEY.exec(line.text);
            if (m === null) {
                return fail(line, 'not a key');
            }
            const read = scalar(line, m[1] ?? '');
            const key = typeof read === 'string' ? read : JSON.stringify(read);
            if (Object.hasOwn(map, key)) {
                fail(line, `${key} twice`);
            }
            at++;
            map[key] = valueAfter(line, m[2] ?? '', indent);
        }
        return map;
    };

    const readSequence = (indent: number): Yaml[] => {
        const seq: Yaml[] = [];
        for (let line = peek(); line !== undefined && line.indent === indent && (line.text === '-' || line.text.startsWith('- ')); line = peek()) {
            const rest = line.text.slice(1);
            const content = rest.trimStart();
            if (content === '' || content.startsWith('#')) {
                at++;
                const next = peek();
                seq.push(next !== undefined && next.indent > indent ? readBlock(next.indent) : null);
            } else if (KEY.test(content) && !/^["'[]/.test(content)) {
                // `- key: value` opens a mapping at the content's column: the line is read again as its first key.
                const opened = indent + 1 + (rest.length - content.length);
                lines[at] = { n: line.n, raw: ' '.repeat(opened) + content, indent: opened };
                seq.push(readMapping(opened));
            } else {
                at++;
                seq.push(valueAfter(line, content, indent));
            }
        }
        return seq;
    };

    const readBlock = (indent: number): Yaml => {
        const line = peek();
        return line !== undefined && (line.text === '-' || line.text.startsWith('- ')) ? readSequence(indent) : readMapping(indent);
    };

    const first = peek();
    if (first === undefined) {
        return null;
    }
    if (first.indent !== 0) {
        fail(first, 'the document does not start at column 0');
    }
    const doc = readBlock(0);
    const rest = peek();
    if (rest !== undefined) {
        fail(rest, 'indented inconsistently with what precedes it');
    }
    return doc;
}
