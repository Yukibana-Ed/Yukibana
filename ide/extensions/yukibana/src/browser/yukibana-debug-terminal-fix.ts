/**
 * SPDX-License-Identifier: MIT
 */
import { DebugSession } from '@theia/debug/lib/browser/debug-session';

/** Whether {@link answerRunInTerminalAsVsCode} ran. */
let answered = false;

/**
 * Makes Theia answer a debug adapter's `runInTerminal` request as VS Code does: with the terminal's shell as
 * `shellProcessId`, not as `processId`.
 *
 * Theia (1.76) returns the shell's process id as `processId`, the id of the program the adapter asked for. js-debug
 * then watches the shell for the program's end, and the shell outlives the program: the terminal stays open for the
 * next run. So a program run in the terminal never ended its session, and every later Run asked "'Run' is already
 * running. Do you want to start another instance?". Answered as VS Code answers, js-debug watches the program itself,
 * whose id its bootloader reports, and the session ends when the program does.
 *
 * Every debugger's sessions are made by subclasses of {@link DebugSession} that keep its `runInTerminal`, the plugins'
 * included, so the method is replaced on the class itself; there is no binding to replace. Does it once, however many times it is called.
 */
export function answerRunInTerminalAsVsCode(): void {
    if (answered) {
        return;
    }
    answered = true;
    const original = DebugSession.prototype['runInTerminal'];
    DebugSession.prototype['runInTerminal'] = async function (this: DebugSession, request) {
        const { processId } = await original.call(this, request);
        return { shellProcessId: processId };
    };
}
