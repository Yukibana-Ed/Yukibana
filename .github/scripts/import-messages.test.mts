import { describe, expect, test } from 'vitest';
import { rewriteMessage } from './import-messages.mts';

describe("Papers' commit messages", () => {
    test("a bare #N is Papers' pull request, as a squash subject, a list or in prose", () => {
        const message = ['Merge plan (#145)', '', 'Closes #142', '**#141: comments**', "Replaces #135, #3 and #1. I couldn't download #150's file."].join('\n');
        const { message: out, references } = rewriteMessage(message, false);
        expect(out).toBe(
            [
                'Merge plan (Yukibana-Ed/papers#145)',
                '',
                'Closes Yukibana-Ed/papers#142',
                '**Yukibana-Ed/papers#141: comments**',
                "Replaces Yukibana-Ed/papers#135, Yukibana-Ed/papers#3 and Yukibana-Ed/papers#1. I couldn't download Yukibana-Ed/papers#150's file.",
            ].join('\n'),
        );
        expect(references.map(r => r.why)).toEqual(Array(7).fill('papers'));
    });

    test("a number the message names with another repository is that repository's (d0be435)", () => {
        const message = "Editor colours (#115)\n\nfrom `editor.json` (Yukibana-Ed/Yukibana#153)\n\nPins the design package at 7fcfbdb (#153's squash commit).\n";
        const { message: out, references } = rewriteMessage(message, false);
        expect(out).toBe(
            "Editor colours (Yukibana-Ed/papers#115)\n\nfrom `editor.json` (Yukibana-Ed/Yukibana#153)\n\nPins the design package at 7fcfbdb (Yukibana-Ed/Yukibana#153's squash commit).\n",
        );
        expect(references.map(r => [r.line, r.why])).toEqual([
            [1, 'papers'],
            [3, 'joined'],
            [5, 'named'],
        ]);
    });

    test('a number two other repositories name is left alone', () => {
        const message = 'x\n\nsveltejs/svelte#7 and sveltejs/kit#7; see #7\n';
        expect(rewriteMessage(message, false)).toEqual({
            message,
            references: [
                { line: 3, text: '#7', became: undefined, why: 'joined' },
                { line: 3, text: '#7', became: undefined, why: 'joined' },
                { line: 3, text: '#7', became: undefined, why: 'ambiguous' },
            ],
        });
    });

    test("another repository's reference, a TeX parameter, an entity, a link and a URL are left alone", () => {
        const message = [
            's',
            '',
            'sveltejs/svelte#19030, `\\def\\x#1.{…}`, &#123;, <code>#4</code>',
            '[see #12](https://example.com/a#13) and [two',
            'lines #14](#15), https://github.com/o/r/issues/1#16 x',
            '<a href="https://github.com/sveltejs/kit/pull/17547">#17547</a>',
        ].join('\n');
        const { message: out, references } = rewriteMessage(message, false);
        expect(out).toBe(message);
        expect(references.map(r => `${r.text} ${r.why}`)).toEqual([
            '#19030 joined',
            '#1 joined',
            '#123 joined',
            '#4 joined',
            '#12 link text',
            '#13 joined',
            '#14 link text',
            '#15 link target',
            '#16 joined',
            '#17547 joined',
        ]);
    });

    test("in a commit Dependabot wrote, only the subject is Papers': the body quotes other projects' notes", () => {
        const message = 'bump the svelte group (#2)\n\nfix: a thing (#17627)\nfixes #9\n';
        const { message: out, references } = rewriteMessage(message, true);
        expect(out).toBe('bump the svelte group (Yukibana-Ed/papers#2)\n\nfix: a thing (#17627)\nfixes #9\n');
        expect(references.map(r => r.why)).toEqual(['papers', 'dependabot body', 'dependabot body']);
    });

    test('a message without a reference comes back unchanged, to the byte', () => {
        const message = 'Subject\n\nBody with # and #x and C# and 100%\n\n\n';
        expect(rewriteMessage(message, false)).toEqual({ message, references: [] });
    });
});
