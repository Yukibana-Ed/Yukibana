import { PreferenceProxy, PreferenceSchema, PreferenceScope } from '@theia/core';

export const AUTHORING_ENABLE_PREFERENCE_ID = 'yukibana.authoring.enable';
export const AUTHORING_PREVIEW_SOURCE_PREFERENCE_ID = 'yukibana.authoring.preview.source';

export const AuthoringPreferencesSchema: PreferenceSchema = {
    properties: {
        [AUTHORING_ENABLE_PREFERENCE_ID]: {
            type: 'boolean',
            description: 'Enable authoring tools',
            default: false,
            scope: PreferenceScope.User,
        },
        [AUTHORING_PREVIEW_SOURCE_PREFERENCE_ID]: {
            type: 'string',
            description: 'Path to the source project for the opened preview',
            scope: PreferenceScope.Workspace,
        },
    },
};

class AuthoringPreferencesContribution {
    [AUTHORING_ENABLE_PREFERENCE_ID]: boolean;
    [AUTHORING_PREVIEW_SOURCE_PREFERENCE_ID]: string;
}

export const AuthoringPreferences = Symbol('AuthoringPreferences');
export type AuthoringPreferences = PreferenceProxy<AuthoringPreferencesContribution>;
