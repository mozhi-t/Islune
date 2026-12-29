import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { invoke } from './helpers.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
export const focusId = 'com.islune.e2efocus';
export const grants = ['storage.own', 'notifications.send', 'scheduler.own'];

export async function focusFixture(version = '1.0.0', { id = focusId, extraTables = [] } = {}) {
  const base = join(root, '.test-runtime');
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, 'native-plugin-'));
  await mkdir(join(directory, 'database'));
  await mkdir(join(directory, 'ui'));
  const original = join(root, 'plugins/examples/focus-timer');
  const manifest = JSON.parse(await readFile(join(original, 'manifest.json'), 'utf8'));
  manifest.id = id;
  manifest.version = version;
  manifest.dbNamespace = id.split('.').at(-1);
  manifest.entrypoints.ui = 'ui/index.html';
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
  await copyFile(join(original, 'widgets.json'), join(directory, 'widgets.json'));
  const schema = JSON.parse(await readFile(join(original, 'database/schema.json'), 'utf8'));
  schema.tables.push(...extraTables);
  await writeFile(join(directory, 'database/schema.json'), JSON.stringify(schema));
  // Reuse the actual SDK-compiled Focus Timer. Missing WASM is a test failure, never a skipped mock.
  await copyFile(join(original, 'engine.wasm'), join(directory, 'engine.wasm'));
  await writeFile(
    join(directory, 'ui/index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>Native isolation fixture</title></head><body><h1>Native isolation fixture</h1></body></html>',
  );
  execFileSync(
    process.execPath,
    [join(root, 'packages/plugin-cli/src/cli.mjs'), 'pack', directory],
    { cwd: root, stdio: 'pipe', timeout: 30000 },
  );
  return join(directory, 'dist', `${id}-${version}.islune-plugin`);
}

export async function installFocusFixture(options) {
  await invoke('setting_set', { key: 'ui.pluginPreferences', value: { allowThirdParty: true } });
  await invoke('plugin_install', {
    path: await focusFixture('1.0.0', options),
    permissions: grants,
    allowUnsigned: true,
  });
}
