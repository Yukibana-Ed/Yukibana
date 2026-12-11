import { nls, PreferenceService } from '@theia/core';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { ColorContribution } from '@theia/core/lib/browser/color-application-contribution';
import { ColorRegistry } from '@theia/core/lib/browser/color-registry';
import { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { inject, injectable } from '@theia/core/shared/inversify';
import { AUTHORING_PREVIEW_SOURCE_PREFERENCE_ID } from '../../common/authoring-preference-contribution';

export const CONTEXT_KEY_ID = 'yukibana.isPreview';

@injectable()
export class AuthoringPreviewIndicator implements FrontendApplicationContribution, ColorContribution {
    @inject(PreferenceService) protected readonly preferences!: PreferenceService;
    @inject(ContextKeyService) protected readonly contextKeys!: ContextKeyService;

    async onStart(): Promise<void> {
        await this.preferences.ready;
        const source = this.preferences.get<string>(AUTHORING_PREVIEW_SOURCE_PREFERENCE_ID);
        const isPreview = source !== undefined;
        this.contextKeys.createKey<boolean>(CONTEXT_KEY_ID, isPreview);
        document.body.classList.toggle('yukibana-preview', isPreview);
    }

    registerColors(colors: ColorRegistry): void {
        colors.register(
            {
                id: 'yukibana-previewBorder',
                description: nls.localize('yukibana/authoring/previewBorderColor', 'The color of the overlayed border shown when in a preview workspace'),
                defaults: {
                    dark: '#79be87',
                    hcDark: '#79be87',
                    light: '#00774e',
                    hcLight: '#00774e',
                },
            },
            {
                id: 'yukibana-previewFg',
                description: nls.localize('yukibana/authoring/previewFgColor', 'The foreground color of the window title when in a preview workspace'),
                defaults: {
                    dark: '#000000',
                    hcDark: '#000000',
                    light: '#ffffff',
                    hcLight: '#ffffff',
                },
            },
        );
    }
}
