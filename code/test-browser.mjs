import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';

// Use the project's Playwright installation, or the local development runtime.
const require = createRequire(import.meta.url);
let modulePath;
try {
  modulePath = require.resolve('playwright');
} catch {
  const selector = path.join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/selected-framework');
  const framework = (await readFile(selector, 'utf8').catch(() => '')).trim();
  if (!framework) throw new Error('Install Playwright with npm install --prefix code --no-save playwright');
  modulePath = path.join(framework, 'dependencies/node/node_modules/playwright');
}
export const {chromium} = require(modulePath);
