/** What a biblatex control file (.bcf) tells before biber runs: the versions it was written by, the data sources biber
 *  reads, and a key that is the same for two control files exactly when biber, given the same data sources, writes the
 *  same .bbl from both. */

/** A data source of a section (`<bcf:datasource>`), as the control file names it. */
export interface DataSource {
    /** The refsection it belongs to. */
    readonly section: string;
    /** `file` for a file; biber also knows remote sources (`http://…` names of `file` type). */
    readonly type: string;
    /** `bibtex`, `biblatexml`, … */
    readonly datatype: string;
    /** Whether the name is a glob pattern. */
    readonly glob: boolean;
    /** The name as `\addbibresource` gave it, unescaped. */
    readonly name: string;
}

/** The facts of a control file. */
export interface ControlFacts {
    /** The control file format's version (`version` of `<bcf:controlfile>`), as `3.11`; null when the file has none. */
    readonly format: string | null;
    /** The biblatex that wrote it (`bltxversion`), as `3.23`; null when the file has none. */
    readonly biblatex: string | null;
    /** The data sources of every section, in the order they are listed. */
    readonly sources: readonly DataSource[];
}

/** The TeX Live year whose biblatex has each version: biber is paired with the biblatex of its year. */
const BIBLATEX_YEARS: Readonly<Record<string, string>> = {
    '3.16': '2020',
    '3.17': '2021',
    '3.19': '2023',
    '3.20': '2024',
    '3.21': '2025',
    '3.23': '2026',
};

/** The TeX Live year whose biblatex has the version `biblatex` (3.19 was in both 2022 and 2023: 2023 is given); null for
 *  a version no TeX Live year from 2020 on ships. */
export function texLiveYear(biblatex: string): string | null {
    return BIBLATEX_YEARS[biblatex] ?? null;
}

/** The version of biblatex that the text of a `biblatex.sty` is (its `\abx@version`, as `3.23`); null when it says
 *  none. */
export function biblatexVersion(sty: string): string | null {
    return /\\def\\abx@version\{([^}]*)\}/.exec(sty)?.[1] ?? null;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** XML character data with its entity and character references replaced. */
function unescape(s: string): string {
    return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, ref: string) => {
        if (ref.startsWith('#x')) return String.fromCodePoint(Number.parseInt(ref.slice(2), 16));
        if (ref.startsWith('#')) return String.fromCodePoint(Number.parseInt(ref.slice(1), 10));
        return ENTITIES[ref] ?? whole;
    });
}

/** The value of the attribute `name` in the attribute text `attrs` of a start tag, unescaped; null when it has none. */
function attribute(attrs: string, name: string): string | null {
    const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs);
    if (m === null) return null;
    return unescape(m[1] ?? m[2] ?? '');
}

/** The facts of the control file `text` (biblatex writes it in UTF-8). A text that is not a control file has no
 *  versions and no sources. */
export function controlFacts(text: string): ControlFacts {
    const head = /<bcf:controlfile\b([^>]*)>/.exec(text);
    const sources: DataSource[] = [];
    for (const data of text.matchAll(/<bcf:bibdata\b([^>]*)>([\s\S]*?)<\/bcf:bibdata>/g)) {
        const section = attribute(data[1] ?? '', 'section') ?? '0';
        for (const ds of (data[2] ?? '').matchAll(/<bcf:datasource\b([^>]*)>([^<]*)<\/bcf:datasource>/g)) {
            const attrs = ds[1] ?? '';
            sources.push({
                section,
                type: attribute(attrs, 'type') ?? 'file',
                datatype: attribute(attrs, 'datatype') ?? 'bibtex',
                glob: attribute(attrs, 'glob') === 'true',
                name: unescape(ds[2] ?? '').trim(),
            });
        }
    }
    return { format: head === null ? null : attribute(head[1] ?? '', 'version'), biblatex: head === null ? null : attribute(head[1] ?? '', 'bltxversion'), sources };
}

/** Whether an attribute value is true as Perl takes it: biber tests `nocite` so. */
function perlTrue(value: string | null): boolean {
    return value !== null && value !== '' && value !== '0';
}

/** The control file `text` with what biber cannot tell apart left out: within each `<bcf:section>` element, every
 *  `<bcf:citekey>` of a key cited already earlier in that element, which is how a citation of an already-cited key
 *  changes the file. Two control files with the same key give, from the same data sources, the same .bbl and the same
 *  WARN and ERROR lines.
 *
 *  Why (Biber.pm `parse_ctrlfile`, biber 2.16 to 2.24): within a section element, biber first makes a list of the
 *  citekeys in which each key is held once at its first place, with that element's `order` and `intorder`, and
 *  `nocite` only while every citation of the key is a `\nocite` (a later `\cite` of it takes `nocite` off the first);
 *  then it takes each key of the list once, the first time it is seen (`get_seenkey`). A later citekey of the key thus
 *  changes nothing but that `nocite`, which the key keeps: the first citation's element is kept, without `nocite` when
 *  a later one has none. Left in, untouched: the key `*` (each one sets the order of "all keys"), every citekey of a
 *  key that a dynamic set (`type="set"`) of that element defines (those are not counted as seen), the `citekeycount`
 *  elements (`citecounter`: they do change with every citation), and anything else of the file. The `order` numbers
 *  are kept as they are: they are sort keys, and with `sorting=none` the first digit of one is the entry's `sortinit`
 *  in the .bbl. */
export function controlKey(text: string): string {
    return text.replace(/(<bcf:section\b[^>]*>)([\s\S]*?)(<\/bcf:section>)/g, (_whole, open: string, body: string, close: string) => {
        const cites = [...body.matchAll(/<bcf:citekey\b([^>]*)>([^<]*)<\/bcf:citekey>/g)];
        const sets = new Set<string>();
        for (const c of cites) if (attribute(c[1] ?? '', 'type') !== null) sets.add(unescape(c[2] ?? ''));
        /** For each key: the index in `cites` of its first plain citekey, and whether a later one is a `\cite`. */
        const first = new Map<string, { readonly at: number; cited: boolean }>();
        const drop = new Set<number>();
        cites.forEach((c, i) => {
            const key = unescape(c[2] ?? '');
            if (key === '*' || sets.has(key)) return;
            const nocite = perlTrue(attribute(c[1] ?? '', 'nocite'));
            const had = first.get(key);
            if (had === undefined) first.set(key, { at: i, cited: !nocite });
            else {
                drop.add(i);
                if (!nocite) had.cited = true;
            }
        });
        if (drop.size === 0) return open + body + close;
        const keepCited = new Set<number>();
        for (const { at, cited } of first.values()) if (cited) keepCited.add(at);
        let out = '';
        let from = 0;
        cites.forEach((c, i) => {
            const at = c.index;
            out += body.slice(from, at);
            from = at + c[0].length;
            // With the white space before it, which biber reads past.
            if (drop.has(i)) {
                out = out.replace(/\s*$/, '');
                return;
            }
            const attrs = c[1] ?? '';
            // A first citation that a later `\cite` makes a citation: as biber has it then.
            const made = keepCited.has(i) && perlTrue(attribute(attrs, 'nocite')) ? attrs.replace(/\s+nocite\s*=\s*(?:"[^"]*"|'[^']*')/, '') : attrs;
            out += `<bcf:citekey${made}>${c[2] ?? ''}</bcf:citekey>`;
        });
        return open + out + body.slice(from) + close;
    });
}
