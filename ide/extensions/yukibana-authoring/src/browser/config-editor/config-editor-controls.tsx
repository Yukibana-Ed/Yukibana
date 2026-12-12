/**
 * SPDX-License-Identifier: MIT
 */
import { URI } from '@theia/core';
import * as React from 'react';
import { JSONSchema } from 'zod/v4/core';

export type Path = (string | number)[];

interface ControlProps {
    schema: JSONSchema.JSONSchema;
    path: Path;
    value: unknown;
    onChange(value: unknown): void;
    services: ControlServices;
    props?: Record<string, unknown>;
}

export interface ControlServices {
    matchGlob(pattern: string): Promise<URI[]>;
    pickFile(): Promise<string | undefined>;
    viewIds(kind: 'views' | 'containers'): { id: string; label: string }[];
}

export type ControlId = 'globList' | 'fileList' | 'filePicker' | 'viewToggles' | 'bytesAsMiB';

/** List of globs relative to the workspace root, showing number of matching files */
const GlobListControl = (props: ControlProps): React.ReactNode => <div key={props.path.join('.')}></div>;

/** List of workspace relative file paths */
const FileListControl = (props: ControlProps): React.ReactNode => <div key={props.path.join('.')}></div>;

/** One workspace file, selected through a file picker */
const FilePickerControl = (props: ControlProps): React.ReactNode => <div key={props.path.join('.')}></div>;

/** List of enabled/disabled views, ids suggested from workspace views */
const ViewTogglesControl = (props: ControlProps): React.ReactNode => <div key={props.path.join('.')}></div>;

/** Number input formatted as MiB but storing bytes */
const BytesAsMiBControl = (props: ControlProps): React.ReactNode => <div key={props.path.join('.')}></div>;

export const controls: Record<ControlId, (props: ControlProps) => React.ReactNode> = {
    globList: GlobListControl, // one row per pattern, match count, "Show files"
    fileList: FileListControl, // like globList, but each entry must be one existing file
    filePicker: FilePickerControl,
    viewToggles: ViewTogglesControl, // key / on-off list, ids suggested from viewIds()
    bytesAsMiB: BytesAsMiBControl, // shows MiB, writes bytes
};
