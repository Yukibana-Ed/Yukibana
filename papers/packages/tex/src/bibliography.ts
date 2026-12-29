/** Which bibliography tool a LaTeX document needs, read from its sources without compiling. */

/** `source` without comments: `%` to the end of the line, unless escaped. Line breaks are kept. */
function uncommented(source: string): string {
    return source.replace(/(^|[^\\])((?:\\\\)*)%.*$/gm, '$1$2');
}

/** The packages that load biblatex, passing it their options. */
const BIBLATEX = new Set(['biblatex', 'biblatex-chicago']);

/** The text from `open` (an index of `[`) to its matching `]`, braces counted, without the brackets; and the index
 *  after it. Null when it is not closed. */
function bracketed(s: string, open: number): { readonly text: string; readonly end: number } | null {
    let depth = 0;
    for (let i = open + 1; i < s.length; i++) {
        const c = s[i];
        if (c === '\\') i++;
        else if (c === '{') depth++;
        else if (c === '}') depth = Math.max(0, depth - 1);
        else if (c === ']' && depth === 0) return { text: s.slice(open + 1, i), end: i + 1 };
    }
    return null;
}

/** The packages `\usepackage` and `\RequirePackage` load in `code`, each with the options given with it. */
function packages(code: string): { readonly name: string; readonly options: string }[] {
    const out: { name: string; options: string }[] = [];
    for (const m of code.matchAll(/\\(?:usepackage|RequirePackage)(?![a-zA-Z@])/g)) {
        let i = m.index + m[0].length;
        const skip = (): void => {
            while (i < code.length && /\s/.test(code[i] ?? '')) i++;
        };
        skip();
        let options = '';
        if (code[i] === '[') {
            const b = bracketed(code, i);
            if (b === null) continue;
            options = b.text;
            i = b.end;
            skip();
        }
        if (code[i] !== '{') continue;
        const close = code.indexOf('}', i);
        if (close < 0) continue;
        for (const name of code.slice(i + 1, close).split(',')) out.push({ name: name.trim(), options });
    }
    return out;
}

/** The bibliography tool the document of `sources` (its main file and the files it includes, as text) needs: biber for
 *  biblatex (loaded by `\usepackage` or `\RequirePackage`, alone or in a list, or by biblatex-chicago) unless its
 *  options choose a BibTeX backend, BibTeX for `\bibliography{…}` without biblatex, else null. Comments are left out.
 *  A guess for choosing what to run before anything is compiled: what a pass writes (a .bcf for biber, `\bibdata` in
 *  the .aux for BibTeX) is what decides once there is a pass. */
export function bibliographyTool(sources: Iterable<string>): 'biber' | 'bibtex' | null {
    let bibtex = false;
    for (const source of sources) {
        const code = uncommented(source);
        for (const p of packages(code)) {
            if (!BIBLATEX.has(p.name)) continue;
            return /(?:^|[,\s])backend\s*=\s*\{?\s*bibtex(?:8|u)?\b/.test(p.options) ? 'bibtex' : 'biber';
        }
        if (/\\bibliography\s*\{/.test(code)) bibtex = true;
    }
    return bibtex ? 'bibtex' : null;
}
