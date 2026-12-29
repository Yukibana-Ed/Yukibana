import { texLiveYear, type ControlFacts } from './bcf.ts';

export { Biber, type BiberRun } from './biber.ts';
export { controlFacts, controlKey, texLiveYear, type ControlFacts, type DataSource } from './bcf.ts';

/** The biber whose output this port reproduces byte for byte. */
export const BIBER_VERSION = '2.24';
/** The TeX Live years whose biblatex this biber is paired with: their documents get the .bbl their own biber writes. */
export const BIBER_YEARS: readonly string[] = ['2026'];

/** Why this biber cannot make the bibliography a control file asks for, as a short phrase; null when it can: when the
 *  file was written by the biblatex of a year in `BIBER_YEARS`, and all its data sources are BibTeX files named
 *  without wildcards. */
export function unsupported(facts: ControlFacts): string | null {
    if (facts.biblatex === null) return 'a control file without a biblatex version';
    const year = texLiveYear(facts.biblatex);
    if (year === null || !BIBER_YEARS.includes(year)) return `biblatex ${facts.biblatex}`;
    for (const s of facts.sources) {
        if (s.type !== 'file' || /^(?:https?|ftps?):\/\//.test(s.name)) return `the remote data source ${s.name}`;
        if (s.datatype !== 'bibtex') return `a ${s.datatype} data source`;
        if (s.glob) return `the data source pattern ${s.name}`;
    }
    return null;
}
