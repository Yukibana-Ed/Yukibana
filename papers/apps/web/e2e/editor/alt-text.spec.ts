import { expect, test } from '@playwright/test';
import { caretAt, openDemo, sessionText, state } from './helpers.ts';

const DRAWING = '\\begin{tikzpicture}';

test('a figure without alternative text is found from the palette and described with a quick fix', async ({ page }) => {
    await openDemo(page);
    const file = await page.evaluate(d => {
        const { session } = Reflect.get(window, '__papersTest') as { session: { files: Record<string, string> } };
        return Object.keys(session.files).find(f => session.files[f]?.includes(d)) ?? '';
    }, DRAWING);
    await caretAt(page, file, 1, 1);

    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('alt text');
    await page.keyboard.press('Enter');
    const before = await sessionText(page, file);
    const line = before.slice(0, before.indexOf(DRAWING)).split('\n').length;
    await expect.poll(async () => (await state(page)).caret?.line).toBe(line);

    await page.keyboard.press('ControlOrMeta+.');
    await page.getByText('Add alt text', { exact: true }).click();
    await page.keyboard.type('Bars, one per year');
    await expect.poll(() => sessionText(page, file)).toContain(`${DRAWING}[alt={Bars, one per year}, `);

    // Undo takes back what was typed, a word at a time, then the option: the source is as it was.
    await expect(async () => {
        await page.keyboard.press('ControlOrMeta+z');
        expect(await sessionText(page, file)).toBe(before);
    }).toPass();
});

test('a figure can be marked decorative, and then has no fix', async ({ page }) => {
    await openDemo(page);
    const [file, line, column] = await page.evaluate(d => {
        const { session } = Reflect.get(window, '__papersTest') as { session: { files: Record<string, string> } };
        const f = Object.keys(session.files).find(x => session.files[x]?.includes(d)) ?? '';
        const lines = (session.files[f] ?? '').split('\n');
        const at = lines.findIndex(l => l.includes(d));
        return [f, at + 1, (lines[at] ?? '').indexOf(d) + 3] as const;
    }, DRAWING);
    await caretAt(page, file, line, column);
    await page.keyboard.press('ControlOrMeta+.');
    await page.getByText('Decorative', { exact: true }).click();
    await expect.poll(() => sessionText(page, file)).toContain(`${DRAWING}[artifact, `);
    await page.keyboard.press('ControlOrMeta+.');
    await expect(page.getByText('Decorative', { exact: true })).toHaveCount(0);
});
