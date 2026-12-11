/**
 * SPDX-License-Identifier: MIT
 */
import { Emitter, nls } from '@theia/core';
import { BaseWidget, codicon, Message } from '@theia/core/lib/browser';
import { WindowService } from '@theia/core/lib/browser/window/window-service';
import { inject, injectable } from '@theia/core/shared/inversify';

/**
 * The Preview of a `typescript-p5` project: the page Vite serves, in a frame, with Reload, Stop and Open in browser
 * above it. Vite reloads the page itself when a file changes; Reload starts the sketch over without one; Stop empties
 * the frame and asks for the server to stop ({@link onDidRequestStop}), as closing the Preview does. Its console is in
 * the Sketch output channel, as the frame's own is out of reach.
 */
@injectable()
export class SketchPreviewWidget extends BaseWidget {
    static readonly ID = 'yukibana-sketch-preview';

    protected readonly frame: HTMLIFrameElement;
    protected url = '';
    protected readonly stopEmitter = new Emitter<void>();
    /** Fires when the student presses Stop: the page is gone from the frame, and its server is not needed. */
    readonly onDidRequestStop = this.stopEmitter.event;

    constructor(@inject(WindowService) protected readonly windowService: WindowService) {
        super();
        this.id = SketchPreviewWidget.ID;
        this.title.label = nls.localize('yukibana/typescript/preview', 'Preview');
        this.title.caption = this.title.label;
        this.title.iconClass = codicon('preview');
        this.title.closable = true;
        this.addClass('yukibana-sketch-preview');

        const bar = document.createElement('div');
        bar.className = 'yukibana-sketch-preview-bar';
        bar.append(
            this.button('refresh', nls.localize('yukibana/typescript/reload', 'Reload'), () => this.reload()),
            this.button('debug-stop', nls.localize('yukibana/typescript/stop', 'Stop'), () => this.stop()),
            this.button('link-external', nls.localize('yukibana/typescript/openInBrowser', 'Open in browser'), () => {
                if (this.url !== '') {
                    this.windowService.openNewWindow(this.url, { external: true });
                }
            }),
        );
        this.frame = document.createElement('iframe');
        this.frame.className = 'yukibana-sketch-preview-frame';
        this.frame.title = this.title.label;
        // The sketch's own origin (127.0.0.1 and a port): it reaches nothing of the IDE's.
        this.frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-pointer-lock allow-downloads');
        this.frame.setAttribute('allow', 'camera; microphone; fullscreen; gamepad; accelerometer; gyroscope');
        this.node.append(bar, this.frame);
        this.toDispose.push(this.stopEmitter);
    }

    /** Shows the page at `url`, loading it again even when it is the page already shown. */
    showPage(url: string): void {
        this.url = url;
        this.frame.src = url;
    }

    /** Loads the page again, the sketch starting over. */
    reload(): void {
        if (this.url !== '') {
            this.frame.src = this.url;
        }
    }

    /** Empties the frame and tells {@link onDidRequestStop}; Run shows the page again. */
    stop(): void {
        this.url = '';
        this.frame.src = 'about:blank';
        this.stopEmitter.fire();
    }

    protected button(icon: string, label: string, run: () => void): HTMLElement {
        const button = document.createElement('button');
        button.className = `theia-button secondary yukibana-sketch-preview-button`;
        button.title = label;
        const glyph = document.createElement('span');
        glyph.className = codicon(icon);
        button.append(glyph, document.createTextNode(` ${label}`));
        button.addEventListener('click', run);
        return button;
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.frame.focus();
    }
}
