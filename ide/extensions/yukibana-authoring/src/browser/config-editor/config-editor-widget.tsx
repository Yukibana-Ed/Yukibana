/**
 * SPDX-License-Identifier: MIT
 */
import { nls, Reference, URI } from '@theia/core';
import { codicon, NavigatableWidget, NavigatableWidgetOptions, ReactWidget, Saveable, SaveableSource } from '@theia/core/lib/browser';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { editor } from '@theia/monaco-editor-core';
import { ITextModel } from '@theia/monaco-editor-core/esm/vs/editor/common/model';
import { MonacoEditorModel } from '@theia/monaco/lib/browser/monaco-editor-model.js';
import { MonacoTextModelService } from '@theia/monaco/lib/browser/monaco-text-model-service.js';
import { getJSONSchemas } from '@yukibana/config/schema';
import * as jsoncParser from 'jsonc-parser';
import * as React from 'react';
import { ConfigEditorServices } from './config-editor-services';
import { Path } from './controls/common';
import { ConfigForm } from './form/config-form';
import { buildFields, collectErrors } from './form/fields';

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
    protected ref: Reference<MonacoEditorModel>;

    protected readonly allFields = buildFields(getJSONSchemas().teacher);

    @postConstruct()
    protected init(): void {
        this.uri = new URI(this.options.uri);
        this.id = `${ConfigEditorWidget.ID}:${this.options.uri}-${this.options.counter ?? 0}`;
        this.title.closable = true;
        this.title.label = ConfigEditorWidget.LABEL;
        this.title.caption = this.uri.path.fsPath();
        this.title.iconClass = codicon('settings');
    }

    async load(uri: URI): Promise<void> {
        this.ref = await this.textModels.createModelReference(uri);
        this.toDispose.push(this.ref);
        this.toDispose.push(this.ref.object.onDidChangeContent(() => this.update()));

        this.update();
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
            formattingOptions: {
                tabSize: 2,
                insertSpaces: true,
                insertFinalNewline: true,
            },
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
        const text = this.ref.object.getText();
        return (
            <ConfigForm
                fields={this.allFields}
                values={jsoncParser.parse(text) ?? {}}
                errors={collectErrors(text)}
                services={this.services}
                // oxlint-disable-next-line typescript/no-explicit-any
                onChange={(path: Path, value: any) => this.setValue(path, value)}
            />
        );
    }
}
