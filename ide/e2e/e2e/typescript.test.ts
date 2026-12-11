/********************************************************************************
 * Copyright (C) 2026 ISC @ HES-SO Valais/Wallis and others.
 *
 * This program and the accompanying materials are made available under the
 * terms of the MIT License, which is available in the project root.
 *
 * SPDX-License-Identifier: MIT
 ********************************************************************************/

import { TheiaApp, TheiaTerminal, TheiaTextEditor } from '@theia/playwright';
import * as path from 'path';
import { expect, test, Workspace } from '../src/fixtures';
import { PatchedTheiaApp } from '../src/theia-explorer-patch';
import { TheiaLanguageIndicator } from '../src/theia-language-indicator';

// A `typescript-node` project without dependencies: preparing it installs Node.js (once per toolchains folder, which
// `YUKIBANA_TOOLCHAINS_DIR` can keep between runs) and runs an `npm install` that needs no network.
test.describe('TypeScript extension', () => {
    let app: TheiaApp;

    test.beforeAll(async ({ launch }) => {
        const ws = new Workspace([path.resolve(__dirname, '..', 'resources-typescript-node')]);
        app = await launch(ws, PatchedTheiaApp);
    });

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
        await editor.undo();
        await expect(lines).toHaveCount(before);
    });

    test('should run the program with the installed Node.js, in a terminal', async () => {
        // The first run in a toolchains folder downloads Node.js.
        test.setTimeout(5 * 60 * 1000);
        await app.page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await app.page.locator('#main-toolbar [data-id="yukibana.typescript.run.toolbar"] .codicon-play').click();
        const tab = app.page.locator('[id^="shell-tab-terminal-"]').last();
        await tab.waitFor({ timeout: 4 * 60 * 1000 });
        const terminal = new TheiaTerminal((await tab.getAttribute('id')) ?? '', app);
        await expect.poll(() => terminal.contents(), { timeout: 60 * 1000 }).toContain('The sum is 6');
    });
});
