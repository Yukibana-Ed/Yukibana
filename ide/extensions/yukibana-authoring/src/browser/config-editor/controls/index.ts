/**
 * SPDX-License-Identifier: MIT
 */
import { ArrayControl, JSONControl, NumberControl, ObjectControl, SelectControl, TextControl, ToggleControl } from './basic';
import { BytesAsMiBControl } from './bytes-as-mib';
import { ControlId, ControlProps } from './common';
import { FileListControl } from './file-list';
import { FilePickerControl } from './file-picker';
import { GlobListControl } from './glob-list';
import { ViewTogglesControl } from './view-toggles';

export const CONTROLS: Record<ControlId, (props: ControlProps) => React.ReactNode> = {
    select: SelectControl,
    toggle: ToggleControl,
    text: TextControl,
    number: NumberControl,
    array: ArrayControl,
    object: ObjectControl,
    json: JSONControl,

    globList: GlobListControl, // one row per pattern, match count, "Show files"
    fileList: FileListControl, // like globList, but each entry must be one existing file
    filePicker: FilePickerControl,
    viewToggles: ViewTogglesControl, // key / on-off list, ids suggested from viewIds()
    bytesAsMiB: BytesAsMiBControl, // shows MiB, writes bytes
};
