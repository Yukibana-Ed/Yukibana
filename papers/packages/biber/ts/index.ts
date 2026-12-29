import { texLiveYear, type ControlFacts } from './bcf.ts';

export { Biber, type BiberOutput, type BiberRun } from './biber.ts';
export { biblatexVersion, controlFacts, controlKey, texLiveYear, type ControlFacts, type DataSource } from './bcf.ts';

/** The newest biber whose output this port reproduces byte for byte (TeX Live 2026's); the older ones are in
 *  `BIBER_YEARS`. */
export const BIBER_VERSION = '2.24';
/** The TeX Live years whose biber this port reproduces (2020: biber 2.16, 2021: 2.17, 2022 and 2023: 2.19, 2024:
 *  2.20, 2025: 2.21, 2026: 2.24): a run told one of them as the option `texlive_year` makes the .bbl, .blg messages
 *  and exit status of that year's biber, which refuses a control file of another format as that biber does. */
export const BIBER_YEARS: readonly string[] = ['2020', '2021', '2022', '2023', '2024', '2025', '2026'];

/** Why this biber cannot make the bibliography a control file asks for, as a short phrase; null when it can: when the
 *  TeX Live year whose biber is to make it is in `BIBER_YEARS`, and all its data sources are BibTeX files named
 *  without wildcards. That year is `year` (the installation's, as the option `texlive_year` is given) when known,
 *  else the year of the biblatex that wrote the file. */
export function unsupported(facts: ControlFacts, year: string | null = null): string | null {
    if (year !== null) {
        if (!BIBER_YEARS.includes(year)) return `TeX Live ${year}`;
    } else {
        if (facts.biblatex === null) return 'a control file without a biblatex version';
        const own = texLiveYear(facts.biblatex);
        if (own === null || !BIBER_YEARS.includes(own)) return `biblatex ${facts.biblatex}`;
    }
    for (const s of facts.sources) {
        if (s.type !== 'file' || /^(?:https?|ftps?):\/\//.test(s.name)) return `the remote data source ${s.name}`;
        if (s.datatype !== 'bibtex') return `a ${s.datatype} data source`;
        if (s.glob) return `the data source pattern ${s.name}`;
    }
    return null;
}
