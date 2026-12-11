import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const pkgPath = path.resolve(process.cwd(), './ide/package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath).toString());
// oxlint-disable-next-line typescript/no-unsafe-member-access
const plugins = pkg['theiaPlugins'] ?? null;
// oxlint-disable-next-line typescript/no-unsafe-member-access
const pluginsExcludeIds = pkg['theiaPluginsExcludeIds'] ?? null;
const hash = crypto.createHash('sha256').update(JSON.stringify([plugins, pluginsExcludeIds]));
process.stdout.write(hash.digest('hex'));
