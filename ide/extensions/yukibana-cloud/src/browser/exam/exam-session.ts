/**
 * SPDX-License-Identifier: MIT
 */
import { CommandService, Disposable, Emitter, ILogger, MessageService, nls, URI } from '@theia/core';
import { CommonCommands, FrontendApplicationContribution, StatusBar, StatusBarAlignment, StorageService } from '@theia/core/lib/browser';
import { inject, injectable, named } from '@theia/core/shared/inversify';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { ReadOnlyPolicy } from '@yukibana/ide-ext/lib/browser/config/read-only-policy';
import { SubmissionService } from '@yukibana/ide-submission-ext/lib/common/submission-protocol';
import { CloudService } from '../../common/cloud-protocol';
import { messageOf } from '../../common/errors';
import {
    Countdown,
    countdown,
    dueWarning,
    ExamTimes,
    formatRemaining,
    givenUpTo,
    MINUTE,
    ProctoringStatus,
    refreshDelay,
    retryDelay,
    serverNow,
    StoredExam,
    timesOf,
    warningSchedule,
} from '../../common/exam-model';
import { EXAM_AUTO_SUBMIT_PREFERENCE, EXAM_WARNINGS_PREFERENCE, ExamPreferences } from '../../common/exam-preferences';
import { ExamStore } from '../../common/exam-protocol';
import { ProjectLocations } from '../project-locations';

/** The status bar item of the exam banner. */
const STATUS_BAR_ID = 'yukibana-exam';
/** The command the banner runs when clicked: the submit dialog, as the toolbar's Submit button. */
const SUBMIT_COMMAND = 'yukibana.submitAssignment';

/** How the automatic submission at the deadline went, for the banner. */
export type AutoSubmission =
    | { readonly state: 'none' }
    | { readonly state: 'sending' }
    | { readonly state: 'retrying'; readonly reason: string }
    | { readonly state: 'sent' }
    | { readonly state: 'failed'; readonly reason: string };

/** What {@link StorageService} keeps of an automatic submission, by project: for which deadline, and whether it went. */
interface AutoSubmissionRecord {
    /** The deadline it is for, as the settings write it. */
    readonly deadline: string;
    /** `pending` from the deadline until the registry accepted it, then `sent`. */
    readonly state: 'pending' | 'sent';
}

/**
 * The exam of the window's project, if it has one: the IDE's side of `docs/exams/design.md` (Start, Deadline) without
 * telemetry.
 *
 * Once the workspace opens, it reads the registry project its `yukibana.json` names and asks {@link ExamStore} for that
 * project's exam settings: at once, then every `refreshAfterSec` (see `refreshDelay`), which is how an extension or a
 * moved start reaches it. Offline, it goes on with the last good copy. Every second it works out where the exam stands
 * by the registry's clock (`countdown`), and:
 * - shows the banner, a status bar item with the title and the time left;
 * - before the deadline, warns at the times of the person's `yukibana.exam.warnings`;
 * - at the deadline, saves every editor, locks the workspace read-only ({@link ReadOnlyPolicy}, open decision 1 of the
 *   plan), and, if `yukibana.exam.autoSubmit` is on, submits a snapshot through the submission service, marked `auto`,
 *   retrying while the registry cannot be reached, until the exam closes.
 *
 * A deadline moved later after it passed unlocks the workspace, and the new deadline is handled afresh. An automatic
 * submission is made only by a window that saw the exam running, or that finds one pending from before a reload: an IDE
 * opened after the deadline does not hand in work late on the student's behalf.
 */
@injectable()
export class ExamSession implements FrontendApplicationContribution {
    /** The IDE's copy of the settings. */
    @inject(ExamStore) protected readonly store!: ExamStore;
    /** Where the workspace folder comes from. */
    @inject(WorkspaceService) protected readonly workspaces!: WorkspaceService;
    /** Which registry project a folder is a copy of. */
    @inject(ProjectLocations) protected readonly locations!: ProjectLocations;
    /** The person's automatic submission and warnings. */
    @inject(ExamPreferences) protected readonly preferences!: ExamPreferences;
    /** Where the banner shows. */
    @inject(StatusBar) protected readonly statusBar!: StatusBar;
    /** Where warnings and the submission's outcome are told. */
    @inject(MessageService) protected readonly messages!: MessageService;
    /** What locks the workspace at the deadline. */
    @inject(ReadOnlyPolicy) protected readonly readOnly!: ReadOnlyPolicy;
    /** What makes the snapshot. */
    @inject(SubmissionService) protected readonly submissions!: SubmissionService;
    /** What sends it. */
    @inject(CloudService) protected readonly cloud!: CloudService;
    /** Where a pending automatic submission is remembered across reloads. */
    @inject(StorageService) protected readonly storage!: StorageService;
    /** What saves every editor before the lock. */
    @inject(CommandService) protected readonly commands!: CommandService;
    /** Where refreshes, locks and submissions are written down. */
    @inject(ILogger) @named('yukibana:Exam') protected readonly logger!: ILogger;

    /** The workspace folder, while one is open. */
    protected root: URI | undefined;
    /** The registry project the folder is a copy of, while it names one. */
    protected projectId: string | undefined;
    /** The copy of the settings in use; `undefined` while the project has no exam (or none is known). */
    protected exam: StoredExam | undefined;
    /** `true` iff the last refresh got no answer, so {@link exam} may be stale. */
    protected offline = false;
    /** When the last refresh started, in ms since the epoch by this computer's clock. */
    protected lastRefresh = 0;
    /** The warnings given, in minutes before the deadline, and for which deadline. */
    protected given: { deadline: number; minutes: Set<number> } = { deadline: NaN, minutes: new Set() };
    /** The deadline the window saw running, so it may submit at it. */
    protected sawRunning: number | undefined;
    /** The deadline already handled (saved, locked, submitted or not), so it is handled once. */
    protected handled: number | undefined;
    /** How the automatic submission at {@link handled} went. */
    protected auto: AutoSubmission = { state: 'none' };
    /** The connection to the telemetry server, while live telemetry runs for this exam; `undefined` otherwise. */
    protected proctoring: ProctoringStatus | undefined;
    /** The emitter of {@link onDidChange}. */
    protected readonly onDidChangeEmitter = new Emitter<void>();
    /** Fires after every tick and refresh, for views that show the exam. */
    readonly onDidChange = this.onDidChangeEmitter.event;

    /** The settings in use, with this window's project; `undefined` while it has no exam. */
    get current(): StoredExam | undefined {
        return this.exam;
    }

    /**
     * Sets the connection to the telemetry server the banner shows, or `undefined` when live telemetry does not run.
     * Called by the telemetry extension; nothing here waits for it, so a collector that cannot be reached never blocks the exam.
     */
    setProctoring(status: ProctoringStatus | undefined): void {
        if (status !== this.proctoring) {
            this.proctoring = status;
            this.tick();
        }
    }

    /** Follows the workspace, the preferences, and a window that comes back after its timers were slowed. */
    async onStart(): Promise<void> {
        await this.workspaces.ready;
        this.workspaces.onWorkspaceChanged(() => {
            void this.follow();
        });
        this.preferences.onPreferenceChanged(() => this.tick());
        window.addEventListener('focus', () => {
            if (this.projectId !== undefined && Date.now() - this.lastRefresh >= refreshDelay(this.exam, this.offline)) {
                void this.refresh();
            }
        });
        // Not awaited: the registry may be slow or away, and the application should not wait for it
        void this.follow();
    }

    /** Takes up the workspace's project: the copy kept, then a fresh one; drops any exam when there is no project. */
    protected async follow(): Promise<void> {
        for (const timer of this.scheduled.values()) {
            timer.dispose();
        }
        this.scheduled.clear();
        const root = (await this.workspaces.roots)[0]?.resource;
        const projectId = root === undefined ? undefined : (await this.locations.projectIdAt(root))?.toLowerCase();
        this.root = root;
        if (projectId !== this.projectId) {
            this.projectId = projectId;
            this.exam = undefined;
            this.sawRunning = this.handled = undefined;
            this.auto = { state: 'none' };
        }
        if (projectId === undefined) {
            this.tick();
            return;
        }
        // The copy kept shows the banner at once, offline too; the registry's answer follows
        this.exam = await this.store.stored(projectId).catch(() => undefined);
        this.tick();
        await this.refresh();
    }

    /** Asks for the settings again, uses what the store keeps, and schedules the next ask. Never rejects. */
    async refresh(): Promise<void> {
        const projectId = this.projectId;
        if (projectId === undefined) {
            return;
        }
        this.lastRefresh = Date.now();
        try {
            const state = await this.store.refresh(projectId);
            if (projectId !== this.projectId) {
                return;
            }
            if (state.exam?.settings.revision !== this.exam?.settings.revision) {
                void this.logger.info(`Exam settings of ${projectId}: revision ${state.exam?.settings.revision ?? 'none'}`);
            }
            this.exam = state.exam;
            this.offline = state.failed;
        } catch (e) {
            // The backend could not be reached: the copy in use stays
            this.offline = true;
            void this.logger.warn(`Could not refresh the exam settings: ${messageOf(e)}`);
        }
        this.schedule(
            window.setTimeout(
                () => {
                    void this.refresh();
                },
                refreshDelay(this.exam, this.offline),
            ),
            'refresh',
        );
        this.tick();
    }

    /** The disposables of the scheduled refresh and the clock, by name, so each is replaced rather than doubled. */
    protected readonly scheduled = new Map<string, Disposable>();

    /** Keeps `timer` as the one timer called `name` of this project, clearing the one before. */
    protected schedule(timer: number, name: 'refresh' | 'clock', repeat = false): void {
        this.scheduled.get(name)?.dispose();
        const disposable = Disposable.create(() => (repeat ? window.clearInterval(timer) : window.clearTimeout(timer)));
        this.scheduled.set(name, disposable);
    }

    /** Works out where the exam stands now, and acts on it: banner, warnings, deadline. */
    protected tick(): void {
        const exam = this.exam;
        if (exam === undefined || this.root === undefined) {
            this.scheduled.get('clock')?.dispose();
            this.scheduled.delete('clock');
            void this.statusBar.removeElement(STATUS_BAR_ID);
            this.readOnly.unlock();
            this.onDidChangeEmitter.fire();
            return;
        }
        if (!this.scheduled.has('clock')) {
            this.schedule(
                window.setInterval(() => this.tick(), 1000),
                'clock',
                true,
            );
        }
        const times = timesOf(exam.settings);
        const now = countdown(times, exam.offset, Date.now());
        if (now.phase === 'running') {
            this.sawRunning = times.deadline;
            this.warn(times, now.remaining);
        }
        if (now.phase === 'over' || now.phase === 'closed') {
            void this.atDeadline(exam, times, now);
        } else if (this.handled !== undefined) {
            // The deadline moved later after it passed: work goes on until the new one
            void this.logger.info('The deadline moved later; unlocking the workspace');
            this.handled = undefined;
            this.auto = { state: 'none' };
            this.readOnly.unlock();
        }
        this.showBanner(exam, times, now);
        this.onDidChangeEmitter.fire();
    }

    /** Gives the warning due now, if any, as the person's `yukibana.exam.warnings` schedules them. */
    protected warn(times: ExamTimes, remaining: number): void {
        if (this.given.deadline !== times.deadline) {
            this.given = { deadline: times.deadline, minutes: new Set() };
        }
        const schedule = warningSchedule(this.preferences[EXAM_WARNINGS_PREFERENCE]);
        const due = dueWarning(schedule, remaining, this.given.minutes);
        if (due === undefined) {
            return;
        }
        for (const m of givenUpTo(schedule, due)) {
            this.given.minutes.add(m);
        }
        // The time actually left: a window opened late says 3 minutes, not the 5 it was due to say
        const left = Math.max(1, Math.round(remaining / MINUTE));
        const at = timeOf(times.deadline);
        const leftText = left === 1 ? nls.localize('yukibana/exam/oneMinuteLeft', '1 minute left') : nls.localize('yukibana/exam/minutesLeft', '{0} minutes left', String(left));
        const then = this.preferences[EXAM_AUTO_SUBMIT_PREFERENCE]
            ? nls.localize('yukibana/exam/warnAuto', 'At {0} your work will be submitted automatically and the editor will become read-only.', at)
            : nls.localize('yukibana/exam/warnManual', 'At {0} the editor will become read-only: submit your work before then.', at);
        void this.messages.warn(`${this.exam?.settings.title ?? ''}: ${leftText}. ${then}`);
    }

    /**
     * Handles the deadline of `times` once: saves every editor, locks the workspace, and submits if the person's setting
     * says so and this window may (see the class). Later calls for the same deadline do nothing.
     */
    protected async atDeadline(exam: StoredExam, times: ExamTimes, now: Countdown): Promise<void> {
        if (this.handled === times.deadline || this.root === undefined || this.projectId === undefined) {
            return;
        }
        this.handled = times.deadline;
        const root = this.root;
        const projectId = this.projectId;
        // Saved before the lock, which would refuse the save and strand the edits in a read-only editor
        await this.commands.executeCommand(CommonCommands.SAVE_ALL.id).catch(e => this.logger.warn(`Could not save every editor at the deadline: ${messageOf(e)}`));
        if (this.handled !== times.deadline) {
            return;
        }
        this.readOnly.lock(root, nls.localize('yukibana/exam/locked', "The deadline of '{0}' has passed: your files are read-only.", exam.settings.title));
        void this.logger.info(`Deadline of ${projectId} passed; workspace locked`);

        const record = this.storage.getData<AutoSubmissionRecord | undefined>(autoKey(projectId));
        const recorded = await record;
        const forThis = recorded?.deadline === exam.settings.timings.deadline ? recorded : undefined;
        if (forThis?.state === 'sent') {
            this.auto = { state: 'sent' };
            return;
        }
        const autoSubmit = this.preferences[EXAM_AUTO_SUBMIT_PREFERENCE];
        const mayStart = this.sawRunning === times.deadline || forThis?.state === 'pending';
        if (!autoSubmit || !mayStart || now.phase === 'closed') {
            return;
        }
        await this.storage.setData<AutoSubmissionRecord>(autoKey(projectId), { deadline: exam.settings.timings.deadline, state: 'pending' });
        await this.autoSubmit(root, projectId, exam, times);
    }

    /**
     * Makes a snapshot of `root` and sends it for `projectId`, marked `auto`, trying again while the registry cannot be
     * reached, until it is accepted or refused, the exam closes, or the deadline or the project changes.
     */
    protected async autoSubmit(root: URI, projectId: string, exam: StoredExam, times: ExamTimes): Promise<void> {
        const stillCurrent = () => this.projectId === projectId && this.handled === times.deadline;
        this.setAuto({ state: 'sending' });
        let preparedId: string | undefined;
        try {
            const preview = await this.submissions.prepare(root.toString());
            preparedId = preview.id;
            if (preview.problems.length > 0) {
                this.fail(projectId, preview.problems.join('; '));
                return;
            }
            for (let failures = 1; stillCurrent(); failures++) {
                if (serverNow(this.exam?.offset ?? exam.offset, Date.now()) >= times.closesAt) {
                    this.fail(projectId, nls.localize('yukibana/exam/closedBeforeSent', 'the exam closed before your work could be sent'));
                    return;
                }
                const result = await this.cloud.submit(projectId, preview.id, 'auto');
                if (result.ok) {
                    await this.storage.setData<AutoSubmissionRecord>(autoKey(projectId), { deadline: exam.settings.timings.deadline, state: 'sent' });
                    this.setAuto({ state: 'sent' });
                    void this.logger.info(`Submitted ${projectId} automatically: ${result.submissionId}`);
                    void this.messages.info(nls.localize('yukibana/exam/autoSubmitted', "Your work on '{0}' was submitted automatically at the deadline.", exam.settings.title));
                    return;
                }
                if (!result.retryable) {
                    this.fail(projectId, result.reason);
                    return;
                }
                void this.logger.warn(`Automatic submission of ${projectId} failed (${result.reason}); trying again`);
                this.setAuto({ state: 'retrying', reason: result.reason });
                await new Promise(resolve => window.setTimeout(resolve, retryDelay(failures)));
            }
        } catch (e) {
            this.fail(projectId, messageOf(e));
        } finally {
            if (preparedId !== undefined) {
                await this.submissions.release(preparedId).catch(() => undefined);
            }
        }
    }

    /** Ends the automatic submission of `projectId` as failed, telling the person why and what is left to do. */
    protected fail(projectId: string, reason: string): void {
        this.setAuto({ state: 'failed', reason });
        void this.storage.setData(autoKey(projectId), undefined);
        void this.logger.error(`Automatic submission of ${projectId} failed: ${reason}`);
        void this.messages.error(
            nls.localize('yukibana/exam/autoSubmitFailed', 'Your work could not be submitted automatically: {0}. Submit it yourself before the exam closes.', reason),
        );
    }

    /** Sets how the automatic submission goes, and shows it. */
    protected setAuto(auto: AutoSubmission): void {
        this.auto = auto;
        this.tick();
    }

    /** Shows the banner for `exam` as it stands (`now`). */
    protected showBanner(exam: StoredExam, times: ExamTimes, now: Countdown): void {
        let text: string;
        let icon = 'mortar-board';
        let backgroundColor: string | undefined;
        switch (now.phase) {
            case 'upcoming':
                text = nls.localize('yukibana/exam/startsIn', 'Starts in {0}', formatRemaining(now.remaining));
                break;
            case 'running':
                text = nls.localize('yukibana/exam/timeLeft', '{0} left', formatRemaining(now.remaining));
                if (now.remaining <= Math.max(0, ...warningSchedule(this.preferences[EXAM_WARNINGS_PREFERENCE])) * MINUTE) {
                    backgroundColor = 'var(--theia-statusBarItem-warningBackground)';
                }
                break;
            case 'over':
            case 'closed':
                icon = 'lock';
                text = this.autoText(now);
                break;
        }
        const tooltip = [
            nls.localize('yukibana/exam/tooltipDeadline', 'Your deadline: {0}', dateTimeOf(times.deadline)),
            nls.localize('yukibana/exam/tooltipCloses', 'Submissions close: {0}', dateTimeOf(times.closesAt)),
        ];
        if (this.offline) {
            tooltip.push(nls.localize('yukibana/exam/tooltipOffline', 'The registry cannot be reached: these are the settings received at {0}.', dateTimeOf(exam.receivedAt)));
        }
        if (this.auto.state === 'failed' || this.auto.state === 'retrying') {
            tooltip.push(this.auto.reason);
        }
        const proctoring = this.proctoring === undefined ? undefined : PROCTORING[this.proctoring];
        if (proctoring !== undefined) {
            tooltip.push(proctoring.tooltip());
        }
        void this.statusBar.setElement(STATUS_BAR_ID, {
            text: `$(${icon}) ${text}${this.offline ? ' $(cloud-offline)' : ''}${proctoring?.icon === undefined ? '' : ` $(${proctoring.icon})`}`,
            tooltip: tooltip.join('\n'),
            alignment: StatusBarAlignment.LEFT,
            priority: 1000,
            backgroundColor,
            command: now.phase === 'closed' ? undefined : SUBMIT_COMMAND,
        });
    }

    /** Returns what the banner says after the deadline: how the automatic submission went, or that the exam is over. */
    protected autoText(now: Countdown): string {
        switch (this.auto.state) {
            case 'sending':
                return nls.localize('yukibana/exam/submitting', 'submitting...');
            case 'retrying':
                return nls.localize('yukibana/exam/retrying', 'offline, will submit when back online');
            case 'sent':
                return nls.localize('yukibana/exam/submitted', 'submitted automatically');
            case 'failed':
                return nls.localize('yukibana/exam/notSubmitted', 'not submitted automatically');
            case 'none':
                return now.phase === 'closed'
                    ? nls.localize('yukibana/exam/closed', 'closed')
                    : nls.localize('yukibana/exam/deadlinePassed', 'deadline passed, closes in {0}', formatRemaining(now.remaining));
        }
    }
}

/**
 * How the banner shows each {@link ProctoringStatus}: a line of its tooltip, and an icon after the time when something
 * is not as it should be. `connected` has none: the telemetry extension's recording indicator, on the right of the
 * status bar, says it already.
 */
const PROCTORING: Record<ProctoringStatus, { readonly icon?: string; readonly tooltip: () => string }> = {
    connecting: { icon: 'sync~spin', tooltip: () => nls.localize('yukibana/exam/proctoringConnecting', 'Proctoring: connecting...') },
    connected: { tooltip: () => nls.localize('yukibana/exam/proctoringConnected', 'Proctoring: connected. Your teacher sees your work live.') },
    reconnecting: {
        icon: 'debug-disconnect',
        tooltip: () => nls.localize('yukibana/exam/proctoringReconnecting', 'Proctoring: the telemetry server cannot be reached, reconnecting. Keep working: nothing is lost.'),
    },
    ended: { icon: 'circle-slash', tooltip: () => nls.localize('yukibana/exam/proctoringEnded', 'Proctoring: ended.') },
    refused: {
        icon: 'warning',
        tooltip: () => nls.localize('yukibana/exam/proctoringRefused', 'Proctoring: the telemetry server refused this IDE (its token is not valid). Tell your teacher.'),
    },
    superseded: {
        icon: 'warning',
        tooltip: () => nls.localize('yukibana/exam/proctoringSuperseded', 'Proctoring: stopped, another window took over this exam. Tell your teacher if it was not yours.'),
    },
};

/** The storage key of the automatic submission of `projectId`. */
function autoKey(projectId: string): string {
    return `yukibana.exam.autoSubmission.${projectId}`;
}

/** Returns the time of `ms` in the person's language, hours and minutes. */
function timeOf(ms: number): string {
    return new Date(ms).toLocaleTimeString(nls.locale, { hour: '2-digit', minute: '2-digit' });
}

/** Returns the date and time of `ms` in the person's language. */
function dateTimeOf(ms: number): string {
    return new Date(ms).toLocaleString(nls.locale, { dateStyle: 'medium', timeStyle: 'short' });
}
