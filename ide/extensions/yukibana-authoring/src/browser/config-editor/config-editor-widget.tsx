/**
 * SPDX-License-Identifier: MIT
 */
import { nls, Reference, URI } from '@theia/core';
import { codicon, Message, NavigatableWidget, NavigatableWidgetOptions, ReactWidget, Saveable, SaveableSource } from '@theia/core/lib/browser';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Diagnostic, DiagnosticSeverity, Range } from '@theia/core/shared/vscode-languageserver-protocol';
import { EditorManager } from '@theia/editor/lib/browser';
import { ProblemManager } from '@theia/markers/lib/browser/problem/problem-manager';
import { editor } from '@theia/monaco-editor-core';
import { ITextModel } from '@theia/monaco-editor-core/esm/vs/editor/common/model';
import { MonacoEditorModel } from '@theia/monaco/lib/browser/monaco-editor-model.js';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service.js';
import { getJSONSchemas } from '@yukibana/config/schema';
import * as jsoncParser from 'jsonc-parser';
import * as React from 'react';
import { ConfigEditorServices } from './config-editor-services';
import { Path } from './controls/common';
import { addSchemaAndVersion, formattingFor } from './form/canonical';
import { ConfigForm } from './form/config-form';
import { buildFields } from './form/fields';
import { checkText, ConfigProblem, problemSentence, rangeOf, TextCheck } from './form/problems';

/** Owner of the editor's markers in the Problems view */
const MARKER_OWNER = 'yukibana-config-editor';
/** Wait after the last edit before checking the disk again */
const DISK_CHECK_DELAY = 300;

export const ConfigEditorWidgetOptions = Symbol('ConfigEditorWidgetOptions');
export interface ConfigEditorWidgetOptions extends NavigatableWidgetOptions {}

@injectable()
export class ConfigEditorWidget extends ReactWidget implements NavigatableWidget, SaveableSource {
    static readonly ID = 'yukibana.config-editor';
    static readonly LABEL = nls.localize('yukibana/authoring/configEditor/title', 'Configuration editor');

    protected uri: URI | undefined;

    @inject(ConfigEditorWidgetOptions) protected readonly options!: ConfigEditorWidgetOptions;

    @inject(MonacoTextModelService) protected readonly textModels!: MonacoTextModelService;
    @inject(ConfigEditorServices) protected readonly services!: ConfigEditorServices;
    @inject(ProblemManager) protected readonly problemManager!: ProblemManager;
    @inject(EditorManager) protected readonly editorManager!: EditorManager;
    protected ref: Reference<MonacoEditorModel>;

    protected readonly jsonSchema = getJSONSchemas().teacher;
    protected readonly allFields = buildFields(this.jsonSchema);

    /** The text's values and problems, updated on every change */
    protected textCheck: TextCheck = { values: {}, config: undefined, problems: [] };
    /** Problems found on disk for the last config that passed the schema */
    protected diskProblems: ConfigProblem[] = [];
    protected diskCheckTimer: ReturnType<typeof setTimeout> | undefined;
    /** Bumped on each disk check, so an older one finishing late is ignored */
    protected diskCheckGeneration = 0;

    @postConstruct()
    protected init(): void {
        this.uri = new URI(this.options.uri);
        this.id = `${ConfigEditorWidget.ID}:${this.options.uri}-${this.options.counter ?? 0}`;
        this.title.closable = true;
        this.title.label = ConfigEditorWidget.LABEL;
        this.title.caption = this.uri.path.fsPath();
        this.title.iconClass = codicon('settings');
        this.node.tabIndex = -1;
    }

    async load(uri: URI): Promise<void> {
        this.ref = await this.textModels.createModelReference(uri);
        this.toDispose.push(this.ref);
        this.toDispose.push(this.ref.object.onDidChangeContent(() => this.contentChanged()));
        this.toDispose.push(this.services.onFilesChanged(() => this.scheduleDiskCheck()));
        // runs for every save of this file while the form is open, from the form or the text editor
        this.toDispose.push(this.ref.object.onModelWillSaveModel(async () => this.writeSchemaAndVersion()));
        this.toDispose.push({
            dispose: () => {
                clearTimeout(this.diskCheckTimer);
                this.problemManager.setMarkers(uri, MARKER_OWNER, []);
            },
        });
        this.contentChanged();
    }

    /**
     * Adds `$schema` and `version` when the file leaves them out (see `addSchemaAndVersion`), just before it is written.
     * Only the changed span is replaced, so the rest of the file, and the cursor in the text
     * editor, stay where they are; it is one undo step.
     */
    protected writeSchemaAndVersion(): void {
        const text = this.ref.object.getText();
        const completed = addSchemaAndVersion(text);
        if (completed === undefined || completed === text) {
            return;
        }
        let start = 0;
        while (start < text.length && start < completed.length && text[start] === completed[start]) {
            start++;
        }
        let end = 0;
        while (end < text.length - start && end < completed.length - start && text[text.length - 1 - end] === completed[completed.length - 1 - end]) {
            end++;
        }
        this.model.pushEditOperations(
            [],
            [this.toMonacoEdit({ offset: start, length: text.length - start - end, content: completed.slice(start, completed.length - end) })],
            // oxlint-disable-next-line unicorn/no-null
            () => null,
        );
    }

    /** Undoes the last change to the file, made from the form or from the text editor */
    undo(): void {
        this.ref.object.undo();
    }

    redo(): void {
        this.ref.object.redo();
    }

    /** Takes the focus when the tab is activated, so the shell sees it as the active widget */
    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        if (!this.node.contains(document.activeElement)) {
            this.node.focus();
        }
    }

    /** All problems, errors first */
    get problems(): ConfigProblem[] {
        const all = [...this.textCheck.problems, ...this.diskProblems];
        return [...all.filter(p => p.severity === 'error'), ...all.filter(p => p.severity === 'warning')];
    }

    protected contentChanged(): void {
        this.textCheck = checkText(this.ref.object.getText(), this.jsonSchema);
        this.publishMarkers();
        this.update();
        this.scheduleDiskCheck();
    }

    protected scheduleDiskCheck(): void {
        clearTimeout(this.diskCheckTimer);
        this.diskCheckTimer = setTimeout(() => this.checkDisk(), DISK_CHECK_DELAY);
    }

    protected async checkDisk(): Promise<void> {
        const generation = ++this.diskCheckGeneration;
        const config = this.textCheck.config;
        // the disk checks need a config that passed the schema, as the build's do
        const problems = config ? await this.services.checkDisk(config) : [];
        if (generation !== this.diskCheckGeneration || this.isDisposed) {
            return;
        }
        this.diskProblems = problems;
        this.publishMarkers();
        this.update();
    }

    /** Puts the problems in Theia's Problems view, and under the text editor's squiggles */
    protected publishMarkers(): void {
        if (this.uri === undefined) {
            return;
        }
        const text = this.ref.object.getText();
        const diagnostics: Diagnostic[] = this.problems.map(problem => ({
            range: this.toRange(rangeOf(text, problem)),
            severity: problem.severity === 'error' ? DiagnosticSeverity.Error : DiagnosticSeverity.Warning,
            message: problemSentence(problem),
            source: 'yukibana',
        }));
        this.problemManager.setMarkers(this.uri, MARKER_OWNER, diagnostics);
    }

    protected toRange({ offset, length }: { offset: number; length: number }): Range {
        const start = this.model.getPositionAt(offset);
        const end = this.model.getPositionAt(offset + length);
        return {
            start: { line: start.lineNumber - 1, character: start.column - 1 },
            end: { line: end.lineNumber - 1, character: end.column - 1 },
        };
    }

    /** Opens the text editor beside the form, on the problem's place in the file */
    protected async revealInText(problem: ConfigProblem): Promise<void> {
        if (this.uri === undefined) {
            return;
        }
        await this.editorManager.open(this.uri, {
            mode: 'activate',
            selection: this.toRange(rangeOf(this.ref.object.getText(), problem)),
            widgetOptions: { mode: 'split-right', ref: this },
        });
    }

    protected get model(): editor.ITextModel & ITextModel {
        return this.ref.object.textEditorModel;
    }

    get saveable(): Saveable {
        return this.ref.object;
    }
    getResourceUri(): URI | undefined {
        return this.uri;
    }
    createMoveToUri(resourceUri: URI): URI {
        return resourceUri;
    }

    protected setValue(path: (string | number)[], value: unknown): void {
        const edits = jsoncParser.modify(this.ref.object.getText(), path, value, {
            // the file's own indentation, as for what is added on save
            formattingOptions: formattingFor(this.ref.object.getText()),
        });
        this.model.pushEditOperations(
            [],
            edits.map(e => this.toMonacoEdit(e)),
            // oxlint-disable-next-line unicorn/no-null
            () => null,
        );
    }

    protected toMonacoEdit(edit: jsoncParser.Edit): editor.IIdentifiedSingleEditOperation {
        const start = this.model.getPositionAt(edit.offset);
        const end = this.model.getPositionAt(edit.offset + edit.length);
        return {
            range: {
                startLineNumber: start.lineNumber,
                startColumn: start.column,
                endLineNumber: end.lineNumber,
                endColumn: end.column,
            },
            text: edit.content,
        };
    }

    protected render(): React.ReactNode {
        return (
            <ConfigForm
                fields={this.allFields}
                values={this.textCheck.values}
                problems={this.problems}
                services={this.services}
                // oxlint-disable-next-line typescript/no-explicit-any
                onChange={(path: Path, value: any) => this.setValue(path, value)}
                onRevealInText={problem => this.revealInText(problem)}
            />
        );
    }
}
