/**
 * SPDX-License-Identifier: MIT
 */
import { Disposable } from '@theia/core';
import { injectable } from '@theia/core/shared/inversify';
import { View, ViewContainer } from '@theia/plugin-ext';
import { PluginViewRegistry } from '@theia/plugin-ext/lib/main/browser/view/plugin-view-registry';

@injectable()
export class CustomPluginViewRegistry extends PluginViewRegistry {
    protected readonly registeredViews: View[] = [];
    protected readonly registeredViewContainers: ViewContainer[] = [];

    registerView(viewContainerId: string, view: View): Disposable {
        this.registeredViews.push(view);
        return super.registerView(viewContainerId, view);
    }

    registerViewContainer(location: string, viewContainer: ViewContainer): Disposable {
        this.registeredViewContainers.push(viewContainer);
        return super.registerViewContainer(location, viewContainer);
    }

    listViews(): { id: string; label: string }[] {
        return this.registeredViews.map(view => ({ id: view.id, label: view.name }));
    }

    listContainers(): { id: string; label: string }[] {
        return this.registeredViewContainers.map(container => ({ id: container.id, label: container.title }));
    }
}
