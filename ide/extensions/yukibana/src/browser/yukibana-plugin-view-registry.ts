/**
 * SPDX-License-Identifier: MIT
 */
import { Disposable } from '@theia/core';
import { inject, injectable } from '@theia/core/shared/inversify';
import { View, ViewContainer } from '@theia/plugin-ext';
import { PluginViewRegistry } from '@theia/plugin-ext/lib/main/browser/view/plugin-view-registry';
import { ConfigProvider } from './config/config-provider';

@injectable()
export class YukibanaPluginViewCatalog {
    protected readonly views = new Map<string, View>();
    protected readonly containers = new Map<string, ViewContainer>();

    recordView(view: View): void {
        this.views.set(view.id, view);
    }

    recordContainer(container: ViewContainer): void {
        this.containers.set(container.id, container);
    }

    removeView(viewId: string): void {
        this.views.delete(viewId);
    }

    removeContainer(containerId: string): void {
        this.containers.delete(containerId);
    }

    listViews(): View[] {
        return Array.from(this.views.values());
    }

    listContainers(): ViewContainer[] {
        return Array.from(this.containers.values());
    }
}

/**
 * The plugins' view registry, with the config's `layout.containers` and `layout.views`: a container or view set false
 * there is never registered, and a view in a container set false is not either. One not named is registered as usual.
 *
 * It reads the config at registration time, so a plugin view registered before the config is ready is judged by the
 * defaults (registered), and a later change to the config does not add or remove anything.
 */
@injectable()
export class YukibanaPluginViewRegistry extends PluginViewRegistry {
    /** The config whose layout says which containers and views are registered. */
    @inject(ConfigProvider) protected readonly configProvider: ConfigProvider;
    @inject(YukibanaPluginViewCatalog) protected readonly catalog!: YukibanaPluginViewCatalog;

    /** Returns `false` iff the config sets the container `containerId` false. */
    protected isContainerEnabled(containerId: string): boolean {
        return this.configProvider.config.layout.containers[containerId] ?? true;
    }

    /** Returns `false` iff the config sets the view `viewId` false. */
    protected isViewEnabled(viewId: string): boolean {
        return this.configProvider.config.layout.views[viewId] ?? true;
    }

    /** Registers `viewContainer` at `location` as Theia does, unless it is disabled; then returns `Disposable.NULL`. */
    registerViewContainer(location: string, viewContainer: ViewContainer): Disposable {
        this.catalog.recordContainer(viewContainer);
        const disposable = this.isContainerEnabled(viewContainer.id) ? super.registerViewContainer(location, viewContainer) : Disposable.NULL;
        return {
            dispose: () => {
                this.catalog.removeView(viewContainer.id);
                disposable.dispose();
            },
        };
    }

    /** Registers `view` in `viewContainerId` as Theia does, unless it or its container is disabled; then returns `Disposable.NULL`. */
    registerView(viewContainerId: string, view: View): Disposable {
        this.catalog.recordView(view);
        const disposable = this.isContainerEnabled(viewContainerId) && this.isViewEnabled(view.id) ? super.registerView(viewContainerId, view) : Disposable.NULL;
        return {
            dispose: () => {
                this.catalog.removeView(view.id);
                disposable.dispose();
            },
        };
    }
}
