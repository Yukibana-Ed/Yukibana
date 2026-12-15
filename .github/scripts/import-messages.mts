// Rewrites the commit messages of Papers' history as scripts/import-monorepo.sh imports it: a `#123` that names a pull
// request or issue of Yukibana-Ed/papers would link to this repository's #123 here, so it becomes
// `Yukibana-Ed/papers#123`. Only where that is what it means: see rewriteMessage.
//
//   node .github/scripts/import-messages.mts [--dependabot] [--commit <id>] [--log <file>] <message >message
//
// git filter-repo's commit callback (scripts/import-monorepo.sh) runs it once for each commit: --dependabot for a
// commit Dependabot wrote, --commit with the commit's id upstream, and --log to append one line for each `#<digits>` in
// the message, tab-separated: the commit, the line, the reference, what it became (empty when left alone) and why.
import { appendFileSync, readFileSync } from 'node:fs';

/** What the import made of one `#<digits>` in a message. */
export interface Reference {
    /** The line it is on, counted from 1 (the subject is line 1). */
    readonly line: number;
    /** `#` and the digits, as the message writes them. */
    readonly text: string;
    /** What it became, or undefined when it was left as it is. */
    readonly became: string | undefined;
    /** Why, as one of the cases of rewriteMessage. */
    readonly why: Why;
}

/** The cases of rewriteMessage, by what decided them. */
export type Why = 'papers' | 'named' | 'ambiguous' | 'joined' | 'link target' | 'link text' | 'url' | 'dependabot body';

/** Papers' repository, whose pull requests and issues a bare `#123` of its history names. */
const PAPERS = 'Yukibana-Ed/papers';

/** A span of the message that a reference inside is left alone in, and why. */
interface Span {
    readonly start: number;
    readonly end: number;
    readonly why: Why;
}

/** Returns the spans of `text` that are a URL, the text of a Markdown link (`[…](`) or an HTML link (`<a …>…</a>`). */
function opaqueSpans(text: string): Span[] {
    const spans: Span[] = [];
    const add = (pattern: RegExp, why: Why) => {
        for (const m of text.matchAll(pattern)) {
            spans.push({ start: m.index, end: m.index + m[0].length, why });
        }
    };
    add(/\bhttps?:\/\/[^\s<>()"'`\]]+/g, 'url');
    add(/\[[^[\]]*\]\(/g, 'link text');
    add(/<a\b[^>]*>[\s\S]*?<\/a>/gi, 'link text');
    return spans;
}

/**
 * Returns `message` with each `#<digits>` that names one of Papers' pull requests or issues written as
 * `Yukibana-Ed/papers#<digits>`, and what was made of every `#<digits>` in it, in their order.
 *
 * A `#<digits>` is rewritten only when it stands alone: not after a word character or one of `/ [ ] . - & >` (so not
 * `owner/repo#1`, `\def\x#1`, `&#123;` or `<code>#1`), not as a link's target (`](#1)`), and not inside a URL, the
 * text of a Markdown link or an HTML link. In a commit Dependabot wrote (`dependabot`), only the subject is read: its
 * body quotes other projects' release notes, whose numbers are theirs. A `#<digits>` whose number the message also
 * writes as `owner/repo#<digits>` for one other repository is that repository's, and becomes `owner/repo#<digits>`
 * (Papers' commit d0be435 names Yukibana-Ed/Yukibana#153, then says `#153's squash commit`); for two or more such
 * repositories it is left alone.
 *
 * Promises: nothing but those `#<digits>` changes, so a message without one comes back unchanged.
 */
export function rewriteMessage(message: string, dependabot: boolean): { message: string; references: Reference[] } {
    const subjectEnd = message.includes('\n') ? message.indexOf('\n') : message.length;
    const spans = opaqueSpans(message);
    const inSpan = (at: number) => spans.find(s => s.start <= at && at < s.end);
    // The repositories other than Papers' that the message names each number with, outside URLs.
    const named = new Map<string, Set<string>>();
    for (const m of message.matchAll(/([\w.-]+\/[\w.-]+)#(\d+)\b/g)) {
        const [, repository = '', number = ''] = m;
        if (inSpan(m.index)?.why === 'url' || repository.toLowerCase() === PAPERS.toLowerCase()) {
            continue;
        }
        named.set(number, (named.get(number) ?? new Set()).add(repository));
    }
    const references: Reference[] = [];
    let out = '';
    let from = 0;
    for (const m of message.matchAll(/#(\d+)\b/g)) {
        const at = m.index;
        const text = m[0];
        const number = m[1] ?? '';
        const line = message.slice(0, at).split('\n').length;
        const span = inSpan(at);
        let why: Why;
        let became: string | undefined;
        if (dependabot && at > subjectEnd) {
            why = 'dependabot body';
        } else if (message.slice(at - 2, at) === '](') {
            why = 'link target';
        } else if (/[\w/[\].&>-]/.test(message.charAt(at - 1))) {
            why = 'joined';
        } else if (span !== undefined) {
            why = span.why;
        } else {
            const repositories = [...(named.get(number) ?? [])];
            why = repositories.length === 0 ? 'papers' : repositories.length === 1 ? 'named' : 'ambiguous';
            became = why === 'papers' ? `${PAPERS}${text}` : why === 'named' ? `${repositories[0] ?? ''}${text}` : undefined;
        }
        references.push({ line, text, became, why });
        if (became !== undefined) {
            out += message.slice(from, at) + became;
            from = at + text.length;
        }
    }
    return { message: out + message.slice(from), references };
}

if (import.meta.main) {
    const args = process.argv.slice(2);
    const dependabot = args.includes('--dependabot');
    const option = (name: string) => {
        const at = args.indexOf(name);
        return at === -1 ? undefined : args[at + 1];
    };
    const commit = option('--commit') ?? '';
    const log = option('--log');
    const known = args.filter(a => a === '--dependabot').length + (option('--commit') === undefined ? 0 : 2) + (log === undefined ? 0 : 2);
    if (known !== args.length || commit.startsWith('-') || log?.startsWith('-') === true) {
        process.stderr.write('usage: node .github/scripts/import-messages.mts [--dependabot] [--commit <id>] [--log <file>] <message >message\n');
        process.exit(2);
    }
    const { message, references } = rewriteMessage(readFileSync(0, 'utf8'), dependabot);
    if (log !== undefined && references.length > 0) {
        const lines = message.split('\n');
        appendFileSync(log, references.map(r => [commit, r.line, r.text, r.became ?? '', r.why, (lines[r.line - 1] ?? '').trim()].join('\t') + '\n').join(''));
    }
    process.stdout.write(message);
}
