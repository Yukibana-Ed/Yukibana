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
import { DEFAULT_TEACHER_SETTINGS, parseTeacherSettings, TeacherConfig } from '@yukibana/config';
import { getJSONSchemas } from '@yukibana/config/schema';
import * as jsoncParser from 'jsonc-parser';
import * as React from 'react';
import { JSONSchema } from 'zod/v4/core';
import { controls, Path } from './config-editor-controls';
import { hints } from './config-editor-layout';
import { ConfigEditorServices } from './config-editor-services';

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

    protected readonly schema = getJSONSchemas().teacher;
    protected config: TeacherConfig = DEFAULT_TEACHER_SETTINGS;
    protected errors: string[] = [];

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
        const parsed = parseTeacherSettings(this.ref.object.getText());
        if (parsed.ok) {
            this.config = parsed.settings;
            this.errors = [];
        } else {
            // TODO: return errors as list from parse function
            this.errors = parsed.error.split('; ');
        }

        return (
            <div>
                <h2>Configuration</h2>
                {this.renderField(this.schema, [], this.config)}
            </div>
        );
    }

    // oxlint-disable-next-line typescript/no-explicit-any
    protected renderField(schema: JSONSchema.JSONSchema, path: Path, value: any): React.ReactNode {
        const key = path.join('.');
        const hint = hints[key];
        if (hint?.control) {
            return controls[hint.control]({
                schema,
                path,
                value,
                onChange: v => this.setValue(path, v),
                services: this.services,
            });
        }

        if (schema.enum) {
            return (
                <select key={key}>
                    {schema.enum.map((opt: string) => (
                        <option key={key + '.' + opt}>{opt}</option>
                    ))}
                </select>
            );
        }
        switch (schema.type) {
            case 'boolean':
                return <input type='checkbox' key={key} />;
            case 'string':
                return <input type='text' key={key} />;
            case 'integer':
            case 'number':
                return <input type='number' key={key} />;
            case 'array':
                return <div key={key}></div>;
            case 'object':
                // oxlint-disable-next-line typescript/no-explicit-any
                return Object.entries(schema.properties ?? {}).map(([k, s]) => this.renderField(s as JSONSchema.JSONSchema, [...path, k], (value as any)?.[k]));
            default:
                return <input type='text' key={key} />;
        }
    }
}
