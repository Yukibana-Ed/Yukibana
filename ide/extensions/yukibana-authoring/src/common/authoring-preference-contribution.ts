import { PreferenceProxy, PreferenceSchema, PreferenceScope } from '@theia/core';

export const AUTHORING_ENABLE_PREFERENCE_ID = 'yukibana.authoring.enable';

export const AuthoringPreferencesSchema: PreferenceSchema = {
    properties: {
        [AUTHORING_ENABLE_PREFERENCE_ID]: {
            type: 'boolean',
            description: 'Enable authoring tools',
            default: false,
            scope: PreferenceScope.User,
        },
    },
};

class AuthoringPreferencesContribution {
    [AUTHORING_ENABLE_PREFERENCE_ID]: boolean;
}

export const AuthoringPreferences = Symbol('AuthoringPreferences');
export type AuthoringPreferences = PreferenceProxy<AuthoringPreferencesContribution>;
