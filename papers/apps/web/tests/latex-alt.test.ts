import { describe as group, expect, it } from 'vitest';
import { describe, figures, undescribedAt } from '#lib/latex/alt.ts';

/** `text` after describing its first figure, with `|` where the caret is; null when there is nothing to describe. */
function after(text: string, how: 'alt' | 'artifact' = 'alt'): string | null {
    const first = figures(text)[0];
    const i = first === undefined ? null : describe(text, first.start, how);
    if (i === null) return null;
    const next = text.slice(0, i.at) + i.text + text.slice(i.at);
    return `${next.slice(0, i.caret)}|${next.slice(i.caret)}`;
}
const described = (text: string): boolean[] => figures(text).map(f => f.described);

group('figures', () => {
    it('finds images and drawings in order, not those in comments or verbatim text', () => {
        const text = String.raw`\includegraphics{a}
% \includegraphics{no}
\begin{verbatim}\includegraphics{no}\end{verbatim}
\verb|\includegraphics{no}|
\begin{tikzpicture}\draw(0,0);\end{tikzpicture}
\includegraphics*[width=1cm] {b}
\includegraphicsx{no}`;
        expect(figures(text).map(f => text.slice(f.start, f.end))).toEqual([
            String.raw`\includegraphics{a}`,
            String.raw`\begin{tikzpicture}`,
            String.raw`\includegraphics*[width=1cm] {b}`,
        ]);
    });

    it('is described by an alt that says something, or by artifact', () => {
        expect(described(String.raw`\includegraphics[alt={A cat, asleep}]{a}`)).toEqual([true]);
        expect(described(String.raw`\includegraphics[alt=A cat]{a}`)).toEqual([true]);
        expect(described(String.raw`\includegraphics[width=1cm, alt={A ] and, commas}]{a}`)).toEqual([true]);
        expect(described(String.raw`\begin{tikzpicture}[scale=2, alt={A line}]`)).toEqual([true]);
        expect(described(String.raw`\includegraphics[artifact]{a}`)).toEqual([true]);
        expect(described(String.raw`\includegraphics[artifact=true]{a}`)).toEqual([true]);
    });

    it('is not described by an empty alt, by artifact=false, or by alt inside another option', () => {
        for (const o of ['', '[]', '[alt=]', '[alt={}]', '[alt={ }]', '[artifact=false]', '[trim={alt=1}]', '[width=1cm]'])
            expect(described(`\\includegraphics${o}{a}`), o).toEqual([false]);
    });

    it('leaves out a figure whose options or file are not typed yet', () => {
        expect(figures(String.raw`\includegraphics[width=1cm`)).toEqual([]);
        expect(figures(String.raw`\includegraphics[alt={a cat]{a}`)).toEqual([]);
        expect(figures(String.raw`\includegraphics`)).toEqual([]);
    });
});

group('describe', () => {
    it('opens an alt with the caret in it, keeping the other options', () => {
        expect(after(String.raw`\includegraphics{a}`)).toBe(String.raw`\includegraphics[alt={|}]{a}`);
        expect(after(String.raw`\includegraphics[]{a}`)).toBe(String.raw`\includegraphics[alt={|}]{a}`);
        expect(after(String.raw`\includegraphics[width=1cm]{a}`)).toBe(String.raw`\includegraphics[alt={|}, width=1cm]{a}`);
        expect(after('\\includegraphics[%\n  width=1cm,\n]{a}')).toBe('\\includegraphics[alt={|}, %\n  width=1cm,\n]{a}');
        expect(after(String.raw`\begin{tikzpicture}[scale=2]`)).toBe(String.raw`\begin{tikzpicture}[alt={|}, scale=2]`);
        expect(after(String.raw`\begin{tikzpicture}\draw(0,0);`)).toBe(String.raw`\begin{tikzpicture}[alt={|}]\draw(0,0);`);
    });

    it("keeps beamer's overlay first", () => {
        expect(after(String.raw`\includegraphics<2->{a}`)).toBe(String.raw`\includegraphics<2->[alt={|}]{a}`);
        expect(after(String.raw`\includegraphics<2>[width=1cm]{a}`)).toBe(String.raw`\includegraphics<2>[alt={|}, width=1cm]{a}`);
    });

    it('uses the empty alt that is there', () => {
        expect(after(String.raw`\includegraphics[width=1cm,alt={}]{a}`)).toBe(String.raw`\includegraphics[width=1cm,alt={|}]{a}`);
        expect(after(String.raw`\includegraphics[alt=]{a}`)).toBe(String.raw`\includegraphics[alt={|}]{a}`);
    });

    it('marks a figure decorative', () => {
        expect(after(String.raw`\includegraphics{a}`, 'artifact')).toBe(String.raw`\includegraphics[artifact|]{a}`);
        expect(after(String.raw`\includegraphics[width=1cm]{a}`, 'artifact')).toBe(String.raw`\includegraphics[artifact|, width=1cm]{a}`);
    });

    it('does nothing to a described figure', () => {
        expect(after(String.raw`\includegraphics[alt={A cat}]{a}`)).toBeNull();
    });
});

group('undescribedAt', () => {
    it('is the figure the offset is in', () => {
        const text = String.raw`x \includegraphics{a} y \includegraphics[alt={b}]{b}`;
        expect(undescribedAt(text, 5)?.start).toBe(2);
        expect(undescribedAt(text, 0)).toBeNull();
        expect(undescribedAt(text, 30)).toBeNull();
    });
});
