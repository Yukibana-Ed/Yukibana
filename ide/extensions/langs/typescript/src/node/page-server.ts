/**
 * SPDX-License-Identifier: MIT
 */
import { ChildProcess, spawn } from 'child_process';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as net from 'net';
import * as path from 'path';
import { markUsed } from './toolchain-cleanup';

/** The line the launcher prints once Vite listens, followed by the page's address. */
export const READY = 'YUKIBANA_PAGE_READY ';

/**
 * The page side of the console bridge, a module the launcher serves itself and the page's `index.html` loads first
 * (a module, not an inline script, so Vite gives it `import.meta.hot`): it keeps the page's console as
 * it is and also sends every message, uncaught error and unhandled rejection over Vite's own socket
 * (`import.meta.hot.send`), which queues them until the socket is open. A value is shown as `console` would show it
 * in a line: strings as they are, errors with their stack, the rest as JSON when it has one, else as `String` does.
 * Vite's own messages ("[vite] connected.") are not sent.
 */
const PAGE_BRIDGE = [
    'if (import.meta.hot) {',
    '  const hot = import.meta.hot;',
    '  const show = v => {',
    "    if (typeof v === 'string') return v;",
    '    if (v instanceof Error) return v.stack || String(v);',
    "    try { const s = JSON.stringify(v); return s === undefined ? String(v) : s.length > 2000 ? s.slice(0, 2000) + '…' : s; } catch { return String(v); }",
    '  };',
    '  const send = (level, args) => {',
    "    if (typeof args[0] === 'string' && args[0].startsWith('[vite]')) return;",
    "    hot.send('yukibana:console', { level, text: args.map(show).join(' ') });",
    '  };',
    "  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {",
    '    const original = console[level].bind(console);',
    '    console[level] = (...args) => { original(...args); send(level, args); };',
    '  }',
    "  addEventListener('error', e => send('error', [e.error ?? e.message]));",
    "  addEventListener('unhandledrejection', e => send('error', ['Uncaught (in promise)', e.reason]));",
    '}',
].join('\n');

/**
 * The launcher, an ES module run by the installed `node` with the project's root and a port: it loads the Vite the
 * project depends on, from its `node_modules`, and serves the project with it, its own `vite.config` included, on
 * 127.0.0.1 and that port alone, plus a plugin that serves {@link PAGE_BRIDGE} and prints what it sends, one line
 * per message, `log` and `info` as they are and the other levels after `[level]`. Then it prints {@link READY} and
 * the address. It exits 2, saying why, when the project has no Vite.
 *
 * It is text, written next to the toolchains when first needed, because the backend is bundled into one file when the
 * IDE is built for production, and a file of this package would not be beside it.
 */
export const LAUNCHER = [
    "import { createRequire } from 'node:module';",
    "import { join } from 'node:path';",
    "import { pathToFileURL } from 'node:url';",
    'const [root, port] = process.argv.slice(2);',
    'let vite;',
    "try { vite = createRequire(join(root, 'package.json')).resolve('vite'); }",
    "catch { console.error('This project has no Vite: its package.json must list vite, and its packages must be installed.'); process.exit(2); }",
    'const { createServer } = await import(pathToFileURL(vite).href);',
    `const bridge = ${JSON.stringify(PAGE_BRIDGE)};`,
    "const BRIDGE_URL = '/@yukibana/console.js';",
    "const BRIDGE_ID = '\\0yukibana-console';",
    'const consoleBridge = {',
    "  name: 'yukibana-console',",
    "  apply: 'serve',",
    "  enforce: 'pre',",
    '  resolveId: id => (id === BRIDGE_URL ? BRIDGE_ID : undefined),',
    '  load: id => (id === BRIDGE_ID ? bridge : undefined),',
    "  transformIndexHtml: () => [{ tag: 'script', attrs: { type: 'module', src: BRIDGE_URL }, injectTo: 'head-prepend' }],",
    '  configureServer(server) {',
    "    server.ws.on('yukibana:console', data => {",
    "      const level = typeof data?.level === 'string' ? data.level : 'log';",
    "      const text = typeof data?.text === 'string' ? data.text : '';",
    "      process.stdout.write((level === 'log' || level === 'info' ? '' : '[' + level + '] ') + text + '\\n');",
    '    });',
    '  },',
    '};',
    'const server = await createServer({',
    '  root,',
    '  clearScreen: false,',
    // Vite 8 forwards warnings and errors itself; the bridge forwards every level, once.
    "  server: { host: '127.0.0.1', port: Number(port), strictPort: true, open: false, forwardConsole: false },",
    '  plugins: [consoleBridge],',
    '});',
    'await server.listen();',
    "const url = server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:' + port + '/';",
    `process.stdout.write(${JSON.stringify(READY)} + url + '\\n');`,
    '',
].join('\n');

/**
 * Returns the launcher's file in `dir`, writing it if it is not there, else marking it used; its name has its hash, so an
 * IDE update brings its own, and the old one goes once unused (`removeUnused`).
 */
export async function launcherFile(dir: string): Promise<string> {
    const hash = createHash('sha256').update(LAUNCHER).digest('hex').slice(0, 12);
    const file = path.join(dir, `page-launcher-${hash}.mjs`);
    try {
        await fs.access(file);
        await markUsed(file, 'launcher');
    } catch {
        await fs.mkdir(dir, { recursive: true });
        const temporary = `${file}.${process.pid}.tmp`;
        await fs.writeFile(temporary, LAUNCHER);
        await fs.rename(temporary, file);
    }
    return file;
}

/** Returns a port of 127.0.0.1 that was free a moment ago. */
export function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const address = server.address();
            server.close(() => (typeof address === 'object' && address !== null ? resolve(address.port) : reject(new Error('No free port.'))));
        });
    });
}

/** A page being served: its address, and the process serving it. */
export interface PageServer {
    readonly url: string;
    readonly process: ChildProcess;
}

/** How to start a {@link PageServer}. */
export interface PageServerOptions {
    /** The installed `node`. */
    readonly node: string;
    /** The launcher's file ({@link launcherFile}). */
    readonly launcher: string;
    /** The project's root folder. */
    readonly root: string;
    /** The environment it runs in (`toolchainEnv`). */
    readonly env: Record<string, string>;
    /** Gets every line the server and the page print, Vite's errors included, but not the {@link READY} line. */
    readonly onOutput: (text: string) => void;
    /** How long to wait for Vite to listen, in milliseconds. Default 60 s: the first start pre-bundles p5.js. */
    readonly timeout?: number;
}

/**
 * Starts serving the page at `options.root` and resolves once Vite listens; rejects, with what the server printed,
 * when it exits first or does not listen within the timeout (and then stops it).
 */
export async function startPageServer(options: PageServerOptions): Promise<PageServer> {
    const port = await freePort();
    const child = spawn(options.node, [options.launcher, options.root, String(port)], {
        cwd: options.root,
        env: options.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
    });
    return new Promise((resolve, reject) => {
        let settled = false;
        let pending = '';
        let printed = '';
        const fail = (message: string): void => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                child.kill();
                reject(new Error(printed.trim() === '' ? message : `${message}\n${printed.trim()}`));
            }
        };
        const timer = setTimeout(() => fail('The page server did not start in time.'), options.timeout ?? 60_000);
        child.stdout?.on('data', (chunk: Buffer) => {
            pending += chunk.toString();
            const lines = pending.split('\n');
            pending = lines.pop() ?? '';
            for (const line of lines) {
                if (!settled && line.startsWith(READY)) {
                    settled = true;
                    clearTimeout(timer);
                    resolve({ url: line.slice(READY.length).trim(), process: child });
                } else {
                    printed += `${line}\n`;
                    options.onOutput(`${line}\n`);
                }
            }
        });
        child.stderr?.on('data', (chunk: Buffer) => {
            printed += chunk.toString();
            options.onOutput(chunk.toString());
        });
        child.on('error', e => fail(`The page server could not be started: ${e.message}`));
        child.on('exit', code => fail(`The page server stopped (exit ${code}).`));
    });
}
