import { describe, expect, it } from 'vitest';
import { bibliographyTool } from '../src/index.ts';

describe('the bibliography tool of a document', () => {
    it('is biber for biblatex, however it is loaded', () => {
        expect(bibliographyTool(['\\usepackage{biblatex}'])).toBe('biber');
        expect(bibliographyTool(['\\usepackage[style=apa]{biblatex}'])).toBe('biber');
        expect(bibliographyTool(['\\RequirePackage{biblatex}'])).toBe('biber');
        expect(bibliographyTool(['\\usepackage{csquotes,biblatex}'])).toBe('biber');
        expect(bibliographyTool(['\\usepackage[authordate]{biblatex-chicago}'])).toBe('biber');
        expect(bibliographyTool(['\\usepackage[\n  style=authoryear,\n  labeldate={year]x},\n]\n  {biblatex}'])).toBe('biber');
        expect(bibliographyTool(['\\usepackage[backend=biber]{biblatex}\\bibliography{refs}'])).toBe('biber');
    });

    it('is BibTeX for a BibTeX backend, or \\bibliography without biblatex', () => {
        expect(bibliographyTool(['\\usepackage[backend=bibtex]{biblatex}'])).toBe('bibtex');
        expect(bibliographyTool(['\\usepackage[style=numeric, backend = bibtex8]{biblatex}'])).toBe('bibtex');
        expect(bibliographyTool(['\\usepackage[label={a]b},backend=bibtexu]{biblatex}'])).toBe('bibtex');
        expect(bibliographyTool(['\\documentclass{article}', '\\bibliography{refs}'])).toBe('bibtex');
    });

    it('leaves out what is commented out', () => {
        expect(bibliographyTool(['% \\usepackage{biblatex}\n\\bibliography{refs}'])).toBe('bibtex');
        expect(bibliographyTool(['%\\usepackage{biblatex}'])).toBeNull();
        expect(bibliographyTool(['50\\% \\usepackage{biblatex}'])).toBe('biber');
        expect(bibliographyTool(['\\\\% \\usepackage{biblatex}'])).toBeNull();
        expect(bibliographyTool(['\\usepackage{biblatexx}', '\\usepackagex{biblatex}'])).toBeNull();
    });
});
