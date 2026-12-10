/**
 * SPDX-License-Identifier: MIT
 */
import { Emitter } from '@theia/core';
import { inject, injectable } from '@theia/core/shared/inversify';
import { OutputChannelManager } from '@theia/output/lib/browser/output-channel';
import type { NodeToolchainClient, OutputSource } from '../common/node-toolchain-protocol';

/** The name of the output channel npm's output goes to. */
export const INSTALL_CHANNEL = 'Node.js';
/** The name of the output channel a sketch's server and page console go to. */
export const SKETCH_CHANNEL = 'Sketch';

/** The frontend end of the toolchain service: npm's output and the sketch's console in output channels, and progress as an event. */
@injectable()
export class NodeToolchainClientImpl implements NodeToolchainClient {
    protected readonly progressEmitter = new Emitter<string>();
    /** Fires each step the backend begins, in a sentence. */
    readonly onDidProgress = this.progressEmitter.event;

    constructor(@inject(OutputChannelManager) protected readonly outputs: OutputChannelManager) {}

    onProgress(message: string): void {
        this.progressEmitter.fire(message);
    }

    onOutput(source: OutputSource, text: string): void {
        this.channel(source).append(text);
    }

    /** Returns the output channel of `source`. */
    channel(source: OutputSource): ReturnType<OutputChannelManager['getChannel']> {
        return this.outputs.getChannel(source === 'install' ? INSTALL_CHANNEL : SKETCH_CHANNEL);
    }
}
