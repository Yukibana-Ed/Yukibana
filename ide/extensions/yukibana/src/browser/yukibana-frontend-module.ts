/**
 * SPDX-License-Identifier: MIT
 */
import { AIIdeActivationServiceImpl } from '@theia/ai-ide/lib/browser/ai-ide-activation-service';
import {
    ApplicationShell,
    ApplicationShellOptions,
    bindViewContribution,
    FrontendApplicationContribution,
    ServiceConnectionProvider,
    WidgetFactory,
} from '@theia/core/lib/browser';
import { bindContributionProvider, CommandContribution, MenuContribution, MessageService } from '@theia/core/lib/common';
import { ContainerModule } from '@theia/core/shared/inversify';
import { RemoteFileSystemProvider } from '@theia/filesystem/lib/common/remote-file-system-provider';
import { ProblemContribution } from '@theia/markers/lib/browser/problem/problem-contribution';
import { ProblemManager } from '@theia/markers/lib/browser/problem/problem-manager';
import { ToolbarDefaultsFactory } from '@theia/toolbar/lib/browser/toolbar-defaults';
import { SYMLINK_SERVICE_PATH, SymlinkService } from '../common/symlink-service';
import { WorkspaceModeResolver } from '../common/yukibana-workspace-mode-resolver';
import { AssignmentPaneContribution } from './assignment/assignment-pane-contribution';
import { AssignmentPaneWidget } from './assignment/assignment-pane-widget';
import { AssignmentResolver } from './assignment/assignment-resolver';
import { bindConfig } from './config/config-contribution';
import { bindLanguageProviderContributions } from './languages/provider-contributions';
import { YukibanaAIIdeActivationService } from './yukibana-ai-ide-activation-service';
import { AssignmentDetailsContribution, AssignmentDetailsService } from './yukibana-assignment-dialog';
import { CleanupFrontendContribution } from './yukibana-cleanup-contribution';
import { answerRunInTerminalAsVsCode } from './yukibana-debug-terminal-fix';
import { YukibanaCommandContribution, YukibanaMenuContribution } from './yukibana-contribution';
import { bindLayout } from './yukibana-layout-contribution';
import { YukibanaMessageMiddlewareContribution, YukibanaMessageService } from './yukibana-message-service';
import { YukibanaProblemCommandContribution, YukibanaProblemContribution } from './yukibana-problem-contribution';
import { YukibanaProblemManager } from './yukibana-problem-manager';
import { YukibanaRemoteFileSystemProvider } from './yukibana-remote-file-system-provider';
import { YukibanaToolbarDefaults } from './yukibana-toolbar-contributions';
import { YukibanaTypingTracker } from './yukibana-typing-tracker';
import { DefaultWorkspaceModeResolver, YukibanaWorkspaceModeService } from './yukibana-workspace-mode-service';

/**
 * The Yukibana extension's frontend: the config and the read-only policy, the assignment pane, and what replaces
 * Theia's own services to follow the config (layout, problems, AI activation, file writes, plugin views, messages,
 * language providers, the toolbar), plus the telemetry of typing, and the answer debuggers get when they run a
 * program in the terminal ({@link answerRunInTerminalAsVsCode}).
 *
 * - Requires: loaded after the Theia modules whose bindings it rebinds (`ProblemManager`, `ProblemContribution`,
 *   `AIIdeActivationServiceImpl`, `RemoteFileSystemProvider`, `ShellLayoutRestorer`, `PluginViewRegistry`); rebinding
 *   one that is not bound throws when the container loads this module.
 */
export default new ContainerModule((bind, unbind, isBound, rebind) => {
    answerRunInTerminalAsVsCode();
    bindConfig(bind);

    bind(CommandContribution).to(YukibanaCommandContribution);
    bind(MenuContribution).to(YukibanaMenuContribution);

    bind(CleanupFrontendContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(CleanupFrontendContribution);

    if (isBound(ToolbarDefaultsFactory)) {
        rebind(ToolbarDefaultsFactory).toConstantValue(YukibanaToolbarDefaults);
    } else {
        bind(ToolbarDefaultsFactory).toConstantValue(YukibanaToolbarDefaults);
    }

    bindLanguageProviderContributions(bind);

    bind(YukibanaProblemManager).toSelf().inSingletonScope();
    rebind(ProblemManager).toService(YukibanaProblemManager);

    bind(YukibanaProblemContribution).toSelf().inSingletonScope();
    rebind(ProblemContribution).toService(YukibanaProblemContribution);
    bind(CommandContribution).to(YukibanaProblemCommandContribution);

    bindLayout(bind, rebind, isBound);

    bind(YukibanaAIIdeActivationService).toSelf().inSingletonScope();
    rebind(AIIdeActivationServiceImpl).toService(YukibanaAIIdeActivationService);

    bind(YukibanaRemoteFileSystemProvider).toSelf().inSingletonScope();
    rebind(RemoteFileSystemProvider).toService(YukibanaRemoteFileSystemProvider);

    bind(AssignmentResolver).toSelf().inSingletonScope();
    bindViewContribution(bind, AssignmentPaneContribution);
    bind(FrontendApplicationContribution).toService(AssignmentPaneContribution);

    bind(AssignmentPaneWidget).toSelf();
    bind(WidgetFactory)
        .toDynamicValue(ctx => ({
            id: AssignmentPaneWidget.ID,
            createWidget: () => ctx.container.get(AssignmentPaneWidget),
        }))
        .inSingletonScope();

    const shellOptions = {
        ...ApplicationShell.DEFAULT_OPTIONS,
        leftPanel: {
            ...ApplicationShell.DEFAULT_OPTIONS.leftPanel,
            initialSizeRatio: 0.3,
        },
    };
    if (isBound(ApplicationShellOptions)) {
        rebind(ApplicationShellOptions).toConstantValue(shellOptions);
    } else {
        bind(ApplicationShellOptions).toConstantValue(shellOptions);
    }

    bindContributionProvider(bind, YukibanaMessageMiddlewareContribution);

    bind(YukibanaMessageService).toSelf().inSingletonScope();
    if (isBound(MessageService)) {
        rebind(MessageService).toService(YukibanaMessageService);
    } else {
        bind(MessageService).toService(YukibanaMessageService);
    }

    bind(YukibanaTypingTracker).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(YukibanaTypingTracker);

    bind(AssignmentDetailsService).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(AssignmentDetailsService);
    bind(FrontendApplicationContribution).to(AssignmentDetailsContribution).inSingletonScope();

    bindContributionProvider(bind, WorkspaceModeResolver);
    bind(YukibanaWorkspaceModeService).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(YukibanaWorkspaceModeService);
    bind(WorkspaceModeResolver).to(DefaultWorkspaceModeResolver).inSingletonScope();

    bind(SymlinkService)
        .toDynamicValue(ctx => ServiceConnectionProvider.createProxy<SymlinkService>(ctx.container, SYMLINK_SERVICE_PATH))
        .inSingletonScope();
});
