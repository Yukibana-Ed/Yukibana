/**
 * SPDX-License-Identifier: MIT
 */
import { nls } from '@theia/core';
import * as React from 'react';
import { ControlProps, ControlServices, effectiveValue, unwrapNullable } from './common';
import { StringListEditor } from './string-list';

/** List of globs relative to the workspace root, showing number of matching files */
export const GlobListControl = (props: ControlProps): React.ReactNode => {
    const { nullable } = unwrapNullable(props.schema);
    const value = effectiveValue(props);
    // oxlint-disable-next-line unicorn/no-null
    const items = Array.isArray(value) ? (value as string[]) : nullable ? null : [];
    const warnOnNoMatch = props.props?.warnOnNoMatch === true;
    return (
        <StringListEditor
            inputId={props.inputId}
            items={items}
            nullable={nullable}
            placeholder={nls.localize('yukibana/authoring/configEditor/globPlaceholder', 'Glob, e.g. src/**/*.rs')}
            onChange={props.onChange}
            renderExtra={pattern => <MatchCount pattern={pattern} services={props.services} warnOnNoMatch={warnOnNoMatch} />}
        />
    );
};

export interface MatchCountProps {
    pattern: string;
    services: ControlServices;
    warnOnNoMatch?: boolean;
    /** Text used instead of the count, for single files: shown when the file is missing */
    missingText?: string;
}

/** "N files" next to a pattern, with a "Show files" toggle listing the matches */
export const MatchCount = ({ pattern, services, warnOnNoMatch, missingText }: MatchCountProps): React.ReactNode => {
    const [matches, setMatches] = React.useState<string[] | undefined>(undefined);
    const [open, setOpen] = React.useState(false);

    // bumped when workspace files change, to match again
    const [filesVersion, setFilesVersion] = React.useState(0);
    React.useEffect(() => {
        const listener = services.onFilesChanged(() => setFilesVersion(v => v + 1));
        return () => listener.dispose();
    }, [services]);

    React.useEffect(() => {
        let cancelled = false;
        services.matchGlob(pattern).then(
            files => !cancelled && setMatches(files),
            () => !cancelled && setMatches([]),
        );
        return () => {
            cancelled = true;
        };
    }, [pattern, services, filesVersion]);

    if (matches === undefined) {
        return <span className='config-match-count'>…</span>;
    }
    if (matches.length === 0) {
        const warn = warnOnNoMatch || missingText !== undefined;
        return (
            <span className={`config-match-count${warn ? ' config-warning' : ''}`}>
                {missingText ?? nls.localize('yukibana/authoring/configEditor/matchesNothing', 'matches no file')}
            </span>
        );
    }
    if (missingText !== undefined) {
        // single file that exists: nothing to say
        return undefined;
    }
    return (
        <span className='config-match-count'>
            {matches.length === 1
                ? nls.localize('yukibana/authoring/configEditor/oneFile', '1 file')
                : nls.localize('yukibana/authoring/configEditor/nFiles', '{0} files', matches.length)}{' '}
            <a href='#' onClick={e => (e.preventDefault(), setOpen(!open))}>
                {open ? nls.localize('yukibana/authoring/configEditor/hideFiles', 'Hide files') : nls.localize('yukibana/authoring/configEditor/showFiles', 'Show files')}
            </a>
            {open && (
                <ul className='config-match-list'>
                    {matches.map(file => (
                        <li key={file}>{file}</li>
                    ))}
                </ul>
            )}
        </span>
    );
};
