/********************************************************************************
 * Copyright (C) 2026 ISC @ HES-SO Valais/Wallis and others.
 *
 * This program and the accompanying materials are made available under the
 * terms of the MIT License, which is available in the project root.
 *
 * SPDX-License-Identifier: MIT
 ********************************************************************************/

import { TheiaApp, TheiaTerminal, TheiaTextEditor } from '@theia/playwright';
import type { Locator } from '@playwright/test';
import * as path from 'path';
import { expect, test, Workspace } from '../src/fixtures';
import { PatchedTheiaApp } from '../src/theia-explorer-patch';
import { TheiaLanguageIndicator } from '../src/theia-language-indicator';

// A `typescript-node` project whose one package is `@types/node`: preparing it installs Node.js (once per toolchains
// folder, which `YUKIBANA_TOOLCHAINS_DIR` can keep between runs), then runs `npm ci`. Run starts its `main` (it has no
// `start` script) and Run Tests its `test` script, so both ways a project says what runs are tried.
test.describe('TypeScript extension', () => {
    let app: TheiaApp;

    test.beforeAll(async ({ launch }) => {
        const ws = new Workspace([path.resolve(__dirname, '..', 'resources-typescript-node')]);
        app = await launch(ws, PatchedTheiaApp);
        // The terminal draws on a canvas: its text is read through the clipboard.
        await app.page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    });

    /** The token `text` on the line of the open editor that contains `line`. */
    function token(line: string, text: string): Locator {
        return app.page
            .locator('.monaco-editor .view-line')
            .filter({ hasText: line })
            .locator('span > span', { hasText: new RegExp(`^${text}$`) });
    }

    test('should set the language of .ts files', async () => {
        await app.openEditor('src/main.ts', TheiaTextEditor);
        const languageIndicator = await app.statusBar.statusIndicator(TheiaLanguageIndicator);
        await languageIndicator.waitForVisible();
        expect(await languageIndicator.getLanguage()).toBe('TypeScript');
    });

    test('should show Run and Run Tests in the toolbar', async () => {
        await expect(app.page.locator('#main-toolbar [data-id="yukibana.typescript.run.toolbar"] .codicon-play')).toBeVisible();
        await expect(app.page.locator('#main-toolbar [data-id="yukibana.typescript.test.toolbar"] .codicon-beaker')).toBeVisible();
    });

    test('should leave Ctrl+Enter to the editor, which inserts a line below as in VS Code', async () => {
        const editor = await app.openEditor('src/main.ts', TheiaTextEditor);
        const lines = app.page.locator('.monaco-editor .view-line');
        const before = await lines.count();
        await editor.placeCursorInLineWithLineNumber(1);
        await app.page.keyboard.press('ControlOrMeta+Enter');
        await expect(lines).toHaveCount(before + 1);
        await expect(app.page.locator('[id^="shell-tab-terminal-"]')).toHaveCount(0);
        // Undo by its key, not the Edit menu: the Electron app on macOS has a native menu, which the page cannot open.
        await app.page.keyboard.press('ControlOrMeta+KeyZ');
        await expect(lines).toHaveCount(before);
    });

    test('should report a type error, and no error once it is gone, the types of the installed packages included', async () => {
        // The first preparation in a toolchains folder downloads Node.js; the TypeScript server restarts once the
        // packages are installed, and only then knows `console`, which `@types/node` declares.
        test.setTimeout(5 * 60 * 1000);
        const editor = await app.openEditor('src/main.ts', TheiaTextEditor);
        await editor.addTextToNewLineAfterLineByLineNumber(4, "const wrong: number = 'six';");
        const wrong = token('const wrong', 'wrong');
        const message = app.page.locator('.monaco-hover').filter({ hasText: "Type 'string' is not assignable to type 'number'" });
        await expect(async () => {
            await app.page.mouse.move(0, 0);
            await wrong.hover();
            await expect(message).toBeVisible({ timeout: 2000 });
        }).toPass({ timeout: 4 * 60 * 1000 });
        await expect(app.page.locator('.monaco-editor .squiggly-error').first()).toBeAttached();
        await app.page.keyboard.press('Escape');
        await editor.deleteLineByLineNumber(5);
        await expect(app.page.locator('#status-bar-problem-marker-status > span').nth(1)).toHaveText('0', { timeout: 4 * 60 * 1000 });
    });

    test('should show the type of what the pointer is on', async () => {
        await app.openEditor('src/main.ts', TheiaTextEditor);
        const signature = app.page.locator('.monaco-hover').filter({ hasText: 'sum(values: readonly number[]): number' });
        await expect(async () => {
            await app.page.mouse.move(0, 0);
            await token('const total', 'sum').hover();
            await expect(signature).toBeVisible({ timeout: 2000 });
        }).toPass({ timeout: 60 * 1000 });
        await app.page.keyboard.press('Escape');
    });

    test("should complete a member from the value's type", async () => {
        const editor = await app.openEditor('src/main.ts', TheiaTextEditor);
        await editor.addTextToNewLineAfterLineByLineNumber(4, 'total.toFix');
        await app.page.keyboard.press('Control+Space');
        await expect(app.page.locator('.monaco-editor .suggest-widget .monaco-list-row').filter({ hasText: 'toFixed' }).first()).toBeVisible({ timeout: 30 * 1000 });
        await app.page.keyboard.press('Escape');
        await editor.deleteLineByLineNumber(5);
    });

    test('should go to the definition of a function in another file', async () => {
        await app.openEditor('src/main.ts', TheiaTextEditor);
        const definition = app.page.locator('[id^="shell-tab-code-editor-opener:"][id*="/src/sum.ts"]');
        await expect(async () => {
            await token('const total', 'sum').click();
            await app.page.keyboard.press('F12');
            await expect(definition).toHaveClass(/theia-mod-active/, { timeout: 2000 });
        }).toPass({ timeout: 60 * 1000 });
    });

    test('should run the program with the installed Node.js, in a terminal, and again once it ended', async () => {
        test.setTimeout(5 * 60 * 1000);
        const run = app.page.locator('#main-toolbar [data-id="yukibana.typescript.run.toolbar"] .codicon-play');
        await run.click();
        const tab = app.page.locator('[id^="shell-tab-terminal-"]').last();
        await tab.waitFor({ timeout: 4 * 60 * 1000 });
        const terminal = new TheiaTerminal((await tab.getAttribute('id')) ?? '', app);
        await expect.poll(() => terminal.contents(), { timeout: 60 * 1000 }).toContain('The sum is 6');
        // The session ends with the program, a moment after it (js-debug watches the process): a second Run then
        // starts in the same terminal, asking nothing. A session that never ended would ask every time.
        const dialog = app.page.locator('.dialogOverlay');
        await expect(async () => {
            await run.click();
            await app.page.waitForTimeout(1000);
            if (await dialog.isVisible()) {
                await dialog.getByRole('button', { name: 'Cancel' }).click();
                throw new Error("'Run' is still running");
            }
        }).toPass({ timeout: 30 * 1000 });
        await expect.poll(async () => (await terminal.contents()).split('The sum is 6').length - 1, { timeout: 60 * 1000 }).toBe(2);
    });

    test("should run the tests with the project's test script, as a task", async () => {
        await app.page.locator('#main-toolbar [data-id="yukibana.typescript.test.toolbar"] .codicon-beaker').click();
        const tab = app.page.locator('[id^="shell-tab-terminal-"]', { hasText: 'Task: Tests' });
        await tab.waitFor({ timeout: 60 * 1000 });
        const terminal = new TheiaTerminal((await tab.getAttribute('id')) ?? '', app);
        await expect.poll(() => terminal.contents(), { timeout: 60 * 1000 }).toMatch(/pass 1\b[\s\S]*fail 0\b/);
    });
});

// The p5.js starter of `templates`, as a teacher's repository holds it: preparing it installs Vite and p5.js from its
// lockfile, so this needs the npm registry.
test.describe('TypeScript extension, a page', () => {
    let app: TheiaApp;

    test.beforeAll(async ({ launch }) => {
        const ws = new Workspace([path.resolve(__dirname, '..', '..', '..', 'templates', 'typescript-p5')]);
        app = await launch(ws, PatchedTheiaApp);
    });

    test('should serve the page into the Preview, its console into the Page channel, until Stop', async () => {
        test.setTimeout(5 * 60 * 1000);
        await app.openEditor('src/sketch.ts', TheiaTextEditor);
        const run = app.page.locator('#main-toolbar [data-id="yukibana.typescript.run.toolbar"] .codicon-play');
        await run.click();
        const frame = app.page.locator('#yukibana-page-preview iframe');
        await expect(frame).toHaveAttribute('src', /^http:\/\/127\.0\.0\.1:\d+\/$/, { timeout: 4 * 60 * 1000 });
        const url = (await frame.getAttribute('src')) ?? '';
        expect((await app.page.request.get(url)).status()).toBe(200);
        await expect(app.page.locator('.view-lines').filter({ hasText: /Canvas:\s\d+\sby\s\d+/ })).toBeVisible({ timeout: 60 * 1000 });
        // The page's types are p5.js's own, installed with it: the sketch has no error.
        await expect(app.page.locator('#status-bar-problem-marker-status > span').nth(1)).toHaveText('0', { timeout: 60 * 1000 });

        await app.page.locator('#yukibana-page-preview button[title="Stop"]').click();
        await expect(frame).toHaveAttribute('src', 'about:blank');
        await expect
            .poll(
                () =>
                    app.page.request.get(url).then(
                        r => r.status(),
                        () => 'stopped',
                    ),
                { timeout: 15 * 1000 },
            )
            .toBe('stopped');

        await run.click();
        await expect(frame).toHaveAttribute('src', /^http:\/\/127\.0\.0\.1:\d+\/$/, { timeout: 60 * 1000 });
        expect((await app.page.request.get((await frame.getAttribute('src')) ?? '')).status()).toBe(200);
    });
});
