/**
 * SPDX-License-Identifier: MIT
 */
import { URI } from '@theia/core';
import { JSONSchema } from 'zod/v4/core';

export type Path = (string | number)[];

export interface ControlProps {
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

export type BasicControlId = 'select' | 'toggle' | 'text' | 'number' | 'array' | 'object' | 'json';
export type ControlId = BasicControlId | 'globList' | 'fileList' | 'filePicker' | 'viewToggles' | 'bytesAsMiB';
