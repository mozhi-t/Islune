// Read only the trusted, locally built plugins checkout supplied by the developer.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [checkout, emulator] = process.argv.slice(2);
if (!checkout)
  throw new Error('Usage: pnpm test:database:plugins <Islune-plugins checkout> [emulator-<port>]');
const source = resolve(checkout);
const plugins = join(source, 'plugins/official');
const dir = mkdtempSync(join(tmpdir(), 'islune-plugin-history-'));
try {
  const history = join(dir, 'schemas.json');
  const json = execFileSync(
    process.execPath,
    ['scripts/check-database-history.mjs', 'HEAD', '--json'],
    {
      cwd: source,
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  writeFileSync(history, json);
  execFileSync(
    process.execPath,
    emulator
      ? ['scripts/test-android-database.mjs', emulator, 'plugins']
      : [
          'scripts/rust.mjs',
          'test',
          '-p',
          'islune',
          '--lib',
          '--locked',
          '--',
          '--ignored',
          'core::database::package_schema_tests',
        ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        ISLUNE_TEST_PLUGIN_HISTORY: history,
        ISLUNE_TEST_PLUGINS: plugins,
        ISLUNE_TEST_NOTES_PLUGIN: join(plugins, 'notes'),
        ISLUNE_TEST_PACKAGE: join(plugins, 'task-list'),
      },
    },
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
