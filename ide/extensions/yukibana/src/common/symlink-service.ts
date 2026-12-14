export const SymlinkService = Symbol('SymlinkService');
export const SYMLINK_SERVICE_PATH = '/services/symlink';
export interface SymlinkService {
    readLink(uri: string): Promise<string | undefined>;
    writeLink(target: string, name: string): Promise<boolean>;
}
