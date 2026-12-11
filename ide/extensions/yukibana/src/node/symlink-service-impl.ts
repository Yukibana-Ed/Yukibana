/**
 * SPDX-License-Identifier: MIT
 */
import { FileUri } from '@theia/core/lib/common/file-uri';
import { injectable } from '@theia/core/shared/inversify';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { SymlinkService } from '../common/symlink-service';

@injectable()
export class SymlinkServiceImpl implements SymlinkService {
    async readLink(uri: string): Promise<string | undefined> {
        const linkPath = FileUri.fsPath(uri);
        try {
            const target = await fs.readlink(linkPath);
            return FileUri.create(path.resolve(path.dirname(linkPath), target)).toString();
        } catch {
            return undefined;
        }
    }

    async writeLink(target: string, name: string): Promise<boolean> {
        const linkPath = FileUri.fsPath(name);
        const targetPath = FileUri.fsPath(target);
        try {
            await fs.link(targetPath, linkPath);
            return true;
        } catch {
            return false;
        }
    }
}
