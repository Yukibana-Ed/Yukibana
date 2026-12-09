/**
 * SPDX-License-Identifier: MIT
 */
// @vitest-environment jsdom
import { ContributionProvider, Disposable, Emitter, Event, URI } from '@theia/core';
import { StatusBar } from '@theia/core/lib/browser';
import { ContextKey, ContextKeyService, ContextKeyValue } from '@theia/core/lib/browser/context-key-service';
import { Deferred } from '@theia/core/lib/common/promise-util';
import { MockLogger } from '@theia/core/lib/common/test/mock-logger';
import { FileService, ReadTextFileOptions, TextFileContent } from '@theia/filesystem/lib/browser/file-service';
import { FileChangesEvent, FileChangeType, FileStat, WatchOptions } from '@theia/filesystem/lib/common/files';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { expect } from 'chai';
import { describe, it } from 'vitest';
import { DEFAULT_CONFIG } from '../../common/yukibana-config';
import { WorkspaceModeResolver } from '../../common/yukibana-workspace-mode-resolver';
import { DefaultWorkspaceModeResolver, YukibanaWorkspaceModeService } from '../yukibana-workspace-mode-service';
import { ConfigProvider } from './config-provider';
import { ReadOnlyPolicy } from './read-only-policy';
import { WorkspaceConfigSource } from './workspace-config-source';

// FileChangeType is an ambient const enum (declared only in a .d.ts), which
// Vitest's per-file transpilation cannot inline, so spell out its values.
// See: https://github.com/eclipse-theia/theia/issues/18240
const UPDATED: FileChangeType = 0;
const ADDED: FileChangeType = 1;
const DELETED: FileChangeType = 2;

/** Project ids, which the config only accepts as uuidv7s. */
const PROJECT_ID = '01a11653-0353-7389-81f4-01837a3ed666';
const NEW_PROJECT_ID = '01a11653-0353-7389-81f4-01837a3ed667';

interface MockFileService extends Pick<FileService, 'exists' | 'read' | 'watch' | 'onDidFilesChange'> {
    write(resource: URI, content: string): void;
    delete(resource: URI): void;
}

interface MockWorkspaceService extends Pick<WorkspaceService, 'ready' | 'onWorkspaceChanged' | 'tryGetRoots'> {
    markReady(): void;
    setRoot(root: URI): void;
}

function createMockFileService(files: Record<string, string>): MockFileService {
    const watched: Set<string> = new Set<string>();
    const changeEmitter = new Emitter<FileChangesEvent>();
    return {
        exists: async (resource: URI): Promise<boolean> => resource.toString() in files,
        read: async (resource: URI, _options?: ReadTextFileOptions): Promise<TextFileContent> => {
            const doc = files[resource.toString()];
            if (doc === undefined) {
                throw new Error();
            }
            return {
                ctime: 0,
                encoding: 'utf-8',
                etag: '',
                mtime: 0,
                name: '',
                resource: resource,
                size: doc.length,
                value: doc,
            };
        },
        watch: (resource: URI, _options: WatchOptions): Disposable => Disposable.create(() => watched.delete(resource.toString())),
        onDidFilesChange: changeEmitter.event,
        write: (resource: URI, content: string) => {
            const path = resource.toString();
            const added = files[path] === undefined;
            files[path] = content;
            changeEmitter.fire(
                new FileChangesEvent([
                    {
                        resource: resource,
                        type: added ? ADDED : UPDATED,
                    },
                ]),
            );
        },
        delete: (resource: URI): void => {
            const path = resource.toString();
            if (files[path] === undefined) {
                return;
            }
            delete files[path];
            changeEmitter.fire(
                new FileChangesEvent([
                    {
                        resource: resource,
                        type: DELETED,
                    },
                ]),
            );
        },
    };
}

function createMockWorkspaceService(initialRoot?: URI): MockWorkspaceService {
    const ready = new Deferred<void>();
    const changeEmitter = new Emitter<FileStat[]>();
    let root: URI | undefined = initialRoot;
    const getRoots = (): FileStat[] =>
        root
            ? [
                  {
                      resource: root,
                      name: root.path.base || root.path.toString(),
                      isFile: false,
                      isDirectory: true,
                      isSymbolicLink: false,
                      isReadonly: false,
                      mtime: 0,
                      ctime: 0,
                      size: 0,
                      etag: '',
                  },
              ]
            : [];
    return {
        ready: ready.promise,
        markReady: () => ready.resolve(),
        setRoot: (newRoot: URI) => {
            root = newRoot;
            changeEmitter.fire(getRoots());
        },
        tryGetRoots: (): FileStat[] => getRoots(),
        onWorkspaceChanged: changeEmitter.event,
    };
}

interface MockContributionProvider<T extends object> extends ContributionProvider<T> {
    getContributions(): T[];
}

function createMockContributionProvider<T extends object>(contributions: T[]): MockContributionProvider<T> {
    return {
        getContributions: () => contributions,
    };
}

interface MockContextKeyService extends Pick<ContextKeyService, 'createKey'> {}

function createMockContextKeyService(): MockContextKeyService {
    const keys = new Map<string, ContextKey>();
    return {
        createKey<T extends ContextKeyValue>(key: string, defaultValue: T | undefined): ContextKey<T> {
            if (keys.has(key)) {
                return keys.get(key)! as ContextKey<T>;
            }
            let keyValue = defaultValue;
            const contextKey = {
                set(value: T | undefined) {
                    keyValue = value;
                },
                get() {
                    return keyValue;
                },
                reset() {
                    keyValue = defaultValue;
                },
            };
            keys.set(key, contextKey);
            return contextKey;
        },
    };
}

interface MockStatusBar extends Pick<StatusBar, 'setElement' | 'removeElement'> {}

function createMockStatusBar(): MockStatusBar {
    return {
        async setElement(_id, _entry) {},
        async removeElement(_id) {},
    };
}

interface MockServices {
    readOnlyPolicy: ReadOnlyPolicy;
    fileService: MockFileService;
    workspaceService: MockWorkspaceService;
    logger: MockLogger;
    provider: ConfigProvider;
}

function setup(initialRoot?: URI): MockServices {
    const readOnlyPolicy = new ReadOnlyPolicy();
    const fileService = createMockFileService({});
    const workspaceService = createMockWorkspaceService();
    const logger = new MockLogger();
    const workspaceModeResolvers = createMockContributionProvider<WorkspaceModeResolver>([new DefaultWorkspaceModeResolver()]);
    const contextKeyService = createMockContextKeyService();
    const statusBar = createMockStatusBar();

    const workspaceConfigSource = new WorkspaceConfigSource();
    Object.assign(workspaceConfigSource, {
        workspaceService: workspaceService,
        files: fileService,
        logger: logger,
    });
    const workspaceModeService = new YukibanaWorkspaceModeService();
    Object.assign(workspaceModeService, {
        resolvers: workspaceModeResolvers,
        workspaceConfigSource: workspaceConfigSource,
        workspace: workspaceService,
        contextKeyService: contextKeyService,
        statusBar: statusBar,
    });
    workspaceModeService.initialize();

    const provider = new ConfigProvider();
    Object.assign(provider, {
        workspaceConfigSource,
        workspaceModeService,
        readOnlyPolicy,
    });
    if (initialRoot !== undefined) {
        workspaceService.setRoot(initialRoot);
    }
    workspaceService.markReady();
    workspaceConfigSource.initialize();
    workspaceModeService.initialize();

    return {
        readOnlyPolicy,
        fileService,
        workspaceService,
        logger,
        provider,
    };
}

function simpleConfig(projectId: string) {
    return `{"version":1,"projectId": "${projectId}"}`;
}

describe('ConfigProvider', () => {
    const root = new URI('file:///');

    it('should apply defaults if no workspace root is defined', async () => {
        const { provider } = setup();
        provider.initialize();

        const config = await provider.ready;
        const defaultConfig = DEFAULT_CONFIG;
        expect(config).to.deep.equal(defaultConfig);
    });

    it('should apply defaults if not config file can be found', async () => {
        const { provider } = setup(root);
        provider.initialize();

        const config = await provider.ready;
        const defaultConfig = DEFAULT_CONFIG;
        expect(config).to.deep.equal(defaultConfig);
    });

    it('should apply defaults if the config is invalid', async () => {
        const { provider, fileService } = setup(root);
        fileService.write(root.resolve('yukibana.json'), 'invalid JSON');
        provider.initialize();

        const config = await provider.ready;
        const defaultConfig = DEFAULT_CONFIG;
        expect(config).to.deep.equal(defaultConfig);
    });

    it('should load a valid config file', async () => {
        const { provider, fileService } = setup(root);
        fileService.write(root.resolve('yukibana.json'), simpleConfig(PROJECT_ID));
        provider.initialize();

        const config = await provider.ready;
        const defaultConfig = DEFAULT_CONFIG;
        expect(config).to.deep.equal({ ...defaultConfig, projectId: PROJECT_ID });
        expect(config).to.deep.equal(provider.config);
    });

    it('should reload if the config has changed', async () => {
        const { provider, fileService } = setup(root);
        fileService.write(root.resolve('yukibana.json'), simpleConfig(PROJECT_ID));
        provider.initialize();

        await provider.ready;
        const configChanged = Event.toPromise(provider.onConfigChanged);
        fileService.write(root.resolve('yukibana.json'), simpleConfig(NEW_PROJECT_ID));
        const newConfig = await configChanged;
        const defaultConfig = DEFAULT_CONFIG;
        expect(newConfig).to.deep.equal({ ...defaultConfig, projectId: NEW_PROJECT_ID });
        expect(newConfig).to.deep.equal(provider.config);
    });

    it('should reload if the workspace root has changed', async () => {
        const root2 = new URI('file:///root2');
        const { provider, fileService, workspaceService } = setup(root);
        fileService.write(root.resolve('yukibana.json'), simpleConfig(PROJECT_ID));
        fileService.write(root2.resolve('yukibana.json'), simpleConfig(NEW_PROJECT_ID));
        provider.initialize();

        await provider.ready;
        const configChanged = Event.toPromise(provider.onConfigChanged);
        workspaceService.setRoot(root2);
        const newConfig = await configChanged;
        const defaultConfig = DEFAULT_CONFIG;
        expect(newConfig).to.deep.equal({ ...defaultConfig, projectId: NEW_PROJECT_ID });
        expect(newConfig).to.deep.equal(provider.config);
    });
});
