import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { editorColors, editorJson, hexContrast, raise, TEXT_CONTRAST } from '../src/editor.js';
import { parseTokens, type Token } from '../src/tokens.js';

const file = (p: string): unknown => JSON.parse(readFileSync(new URL('../' + p, import.meta.url), 'utf8'));
const light = parseTokens(file('tokens/base.tokens.json'));
const dark = parseTokens(file('tokens/dark.tokens.json'));
const darkFull: Token[] = light.map(t => dark.find(d => d.path.join('.') === t.path.join('.')) ?? t);
const themes = { light: editorColors(light), dark: editorColors(darkFull) };

describe("the editor's colours", () => {
    it('are committed as editor/colors.json, built from the tokens', () => {
        expect(readFileSync(new URL('../editor/colors.json', import.meta.url), 'utf8')).toBe(editorJson(light, darkFull));
    });

    // Light's editor (light/app/src/lib/palette.ts and theme.svelte.ts in tothambrus11/yukibana-cloud) had these colours
    // first; Papers takes them from here, so the two editors look the same.
    it("are the colours Light's editor shows", () => {
        expect(themes.dark).toMatchObject({
            background: '#0e1218',
            currentLine: '#171c23',
            selection: '#87c6f240',
            lineNumber: '#989fa9',
            text: { comment: '#9a9fa7', keyword: '#c9a3f5', function: '#80c7f8', string: '#82d9b4', number: '#f6b575' },
            widget: { background: '#12161d', border: '#262c34', chosen: '#163045', match: '#87c6f2' },
        });
        expect(themes.light).toMatchObject({
            background: '#f1f4f8',
            currentLine: '#e7ebf1',
            selection: '#1f689d33',
            lineNumber: '#4f5359',
            text: { comment: '#4d525b', keyword: '#653c9c', function: '#00548e', string: '#005f43', number: '#814100' },
            widget: { background: '#ffffff', border: '#dadee4', chosen: '#cce5fb', match: '#1f689d' },
        });
    });

    it.each(Object.entries(themes))('give every text in the %s theme 7:1 against what it is drawn on', (_, c) => {
        for (const t of [...Object.values(c.text), c.lineNumber]) expect(hexContrast(t, c.background)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        expect(hexContrast(c.activeLineNumber, c.currentLine)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    });

    it.each(Object.entries(themes))('keep the chosen suggestion readable in the %s theme: ink 7:1, its matched letters 4.5:1', (_, c) => {
        expect(hexContrast(c.widget.ink, c.widget.chosen)).toBeGreaterThanOrEqual(7);
        expect(hexContrast(c.widget.match, c.widget.chosen)).toBeGreaterThanOrEqual(4.5);
    });
});

describe('raising a colour', () => {
    it('leaves a colour that already reaches the contrast as it is', () => {
        expect(raise('#000000', '#ffffff')).toBe('#000000');
    });

    it('darkens on a light background and lightens on a dark one', () => {
        expect(hexContrast(raise('#888888', '#ffffff'), '#ffffff')).toBeGreaterThanOrEqual(7);
        expect(raise('#888888', '#ffffff') < '#888888').toBe(true);
        expect(raise('#555555', '#000000') > '#555555').toBe(true);
    });
});
