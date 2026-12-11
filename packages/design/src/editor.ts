/** The code editor's colours, one set per theme, from the tokens: what Light and Papers give Monaco (or any editor that
 *  takes `#rrggbb`), so that every Yukibana editor looks the same.
 *
 *  Every text colour is raised to TEXT_CONTRAST against the surface it is drawn on (Ambrus, 2026-10-24): the `code.*`
 *  tokens pass 4.5:1 for code blocks, an editor is read for hours. Raising keeps a colour's hue and saturation and moves
 *  only its HSL lightness away from the background, by the least (in half-percent steps) that reaches the ratio, judged on
 *  the colour as written in 8-bit hex, which is the colour drawn. Light's editor did this first (light/app/src/lib/palette.ts
 *  in tothambrus11/yukibana-cloud); this is the same arithmetic, so its colours come out the same.
 *
 *  Pure: functions of parsed tokens. `scripts/build.ts` writes the result to `editor/colors.json`. */

import { linearSrgb } from './contrast.ts';
import { colorAt, type Oklch, type Token } from './tokens.ts';

/** The contrast every text colour of the editor reaches against what it is drawn on. */
export const TEXT_CONTRAST = 7;

/** A colour as `#rrggbb`, or `#rrggbbaa` when translucent. */
export type Hex = string;

/** One theme's editor colours. Text colours are raised to TEXT_CONTRAST; the others are the tokens as they are. */
export type EditorColors = {
    /** The editor and its gutter: `code.bg`. */
    readonly background: Hex;
    /** The current line: `code.current-line`. */
    readonly currentLine: Hex;
    /** Selected text: `code.selection`, translucent. */
    readonly selection: Hex;
    /** The cursor: `ink`. */
    readonly cursor: Hex;
    /** The line numbers: `line-strong`, raised against the background. */
    readonly lineNumber: Hex;
    /** The current line's number: `ink`, raised against the current line. */
    readonly activeLineNumber: Hex;
    /** Syntax colours, raised against the background. `plain` is `code.ink`; a type takes `function`'s blue, since
     *  Monaco's grammars mark types and not functions. */
    readonly text: { readonly plain: Hex; readonly comment: Hex; readonly keyword: Hex; readonly function: Hex; readonly string: Hex; readonly number: Hex };
    /** Hovers, suggestions and menus: `surface`, bordered by `line`, a hovered row `sunken`, text `ink` and `soft`, the
     *  chosen suggestion's row `code.suggestion` with its matched letters in `info`. */
    readonly widget: { readonly background: Hex; readonly border: Hex; readonly hover: Hex; readonly ink: Hex; readonly soft: Hex; readonly chosen: Hex; readonly match: Hex };
};

type Rgb = readonly [number, number, number];

const encode = (x: number): number => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);
const decode = (x: number): number => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const byte = (x: number): string =>
    Math.round(Math.min(1, Math.max(0, x)) * 255)
        .toString(16)
        .padStart(2, '0');

/** A colour as the browser draws it in sRGB, clipped per channel, as `#rrggbb`, with an alpha byte when translucent. */
export function hexOf(color: Oklch): Hex {
    const rgb = linearSrgb(color)
        .map(ch => byte(encode(Math.min(1, Math.max(0, ch)))))
        .join('');
    return `#${rgb}${color.alpha === 1 ? '' : byte(color.alpha)}`;
}

const channel = (hex: Hex, i: number): number => parseInt(hex.slice(i, i + 2), 16) / 255;
const rgbOf = (hex: Hex): Rgb => [channel(hex, 1), channel(hex, 3), channel(hex, 5)];
const luminance = ([r, g, b]: Rgb): number => 0.2126 * decode(r) + 0.7152 * decode(g) + 0.0722 * decode(b);

/** The WCAG 2 contrast ratio, 1 to 21, of two opaque `#rrggbb` colours. */
export function hexContrast(a: Hex, b: Hex): number {
    const x = luminance(rgbOf(a));
    const y = luminance(rgbOf(b));
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function toHsl([r, g, b]: Rgb): [number, number, number] {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    if (d === 0) return [0, 0, l * 100];
    const s = d / (1 - Math.abs(2 * l - 1));
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [(h * 60 + 360) % 360, s * 100, l * 100];
}

function fromHsl(h: number, s: number, l: number): Hex {
    const S = s / 100;
    const L = l / 100;
    const k = (n: number): number => (n + h / 30) % 12;
    const a = S * Math.min(L, 1 - L);
    return '#' + [0, 8, 4].map(n => byte(L - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)))).join('');
}

/** `color` (opaque `#rrggbb`) with its lightness moved away from `background` by the least, in half-percent steps, that
 *  reaches `target`; `color` itself when it already does, and white or black when no lightness does. */
export function raise(color: Hex, background: Hex, target = TEXT_CONTRAST): Hex {
    if (hexContrast(color, background) >= target) return color;
    const [h, s, l] = toHsl(rgbOf(color));
    const up = luminance(rgbOf(background)) < 0.5;
    for (let next = l; up ? next <= 100 : next >= 0; next += up ? 0.5 : -0.5) {
        const candidate = fromHsl(h, s, next);
        if (hexContrast(candidate, background) >= target) return candidate;
    }
    return up ? '#ffffff' : '#000000';
}

/** The editor's colours for one theme. `tokens` is that theme's full set: every token, with the theme's colours (for
 *  the dark theme, the base tokens with the dark file's colours in place). Throws a `TokenError` if a colour it needs is
 *  missing. */
export function editorColors(tokens: readonly Token[]): EditorColors {
    const hex = (path: string): Hex => hexOf(colorAt(tokens, `color.${path}`));
    const background = hex('code.bg');
    const currentLine = hex('code.current-line');
    const text = (path: string): Hex => raise(hex(path), background);
    return {
        background,
        currentLine,
        selection: hex('code.selection'),
        cursor: hex('ink'),
        lineNumber: raise(hex('line-strong'), background),
        activeLineNumber: raise(hex('ink'), currentLine),
        text: {
            plain: text('code.ink'),
            comment: text('code.comment'),
            keyword: text('code.keyword'),
            function: text('code.function'),
            string: text('code.string'),
            number: text('code.number'),
        },
        widget: {
            background: hex('surface'),
            border: hex('line'),
            hover: hex('sunken'),
            ink: hex('ink'),
            soft: hex('soft'),
            chosen: hex('code.suggestion'),
            match: hex('info'),
        },
    };
}

/** The contents of `editor/colors.json`: both themes, as JSON with a trailing newline. */
export function editorJson(light: readonly Token[], darkFull: readonly Token[]): string {
    return JSON.stringify({ light: editorColors(light), dark: editorColors(darkFull) }, null, 4) + '\n';
}
