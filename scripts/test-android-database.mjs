// Run the shared Rust tests as an Android shell binary. Never install an app,
// connect to a physical device or read another workspace.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const [serial, suite = 'core'] = process.argv.slice(2);
if (!/^emulator-\d+$/.test(serial))
  throw new Error('Usage: pnpm test:database:android emulator-<port>');
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
const adb = sdk
  ? join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb')
  : 'adb';
const device = (...args) =>
  execFileSync(adb, ['-s', serial, ...args], { encoding: 'utf8', windowsHide: true }).trim();
if (
  device('shell', 'getprop', 'ro.kernel.qemu') !== '1' &&
  device('shell', 'getprop', 'ro.boot.qemu') !== '1'
)
  throw new Error('Use an Android test emulator.');
const arch = device('shell', 'getprop', 'ro.product.cpu.abi');
const target = { x86_64: 'x86_64-linux-android', 'arm64-v8a': 'aarch64-linux-android' }[arch];
if (!target) throw new Error('Unsupported emulator ABI ' + arch);
const build = execFileSync(
  'cargo',
  [
    'test',
    '--locked',
    '-p',
    'islune-mobile',
    '--target',
    target,
    '--lib',
    '--no-run',
    '--message-format=json-render-diagnostics',
  ],
  {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  },
);
const executable = build
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
  .find(
    (entry) =>
      entry.reason === 'compiler-artifact' &&
      entry.target?.name === 'islune_mobile_lib' &&
      entry.executable,
  )?.executable;
if (!executable) throw new Error('Android test executable was not produced.');
const directory = '/data/local/tmp/islune-tests-' + randomUUID();
const filters = {
  core: [
    'plugin_entry::',
    'android::mobile_markdown::',
    'android::updates::',
    'catalog_plugin_updates::release::tests::',
    'core::plugin::manifest::tests::',
    'core::database::',
    'core::sync_core::backup::',
    'core::sync_core::tests::local_migration_snapshots',
    'core::sync_core::tests::local_snapshot_deletion',
    'core::plugin::tests::restoring_a_package_migration',
    'core::plugin::tests::install_journal_',
    'core::plugin::tests::local_upgrade_and_verified_offline_recovery',
    'core::plugin::tests::local_uninstall_with_purge_removes_records',
    'core::plugin::tests::onboarding_installs_a_matching_signed_package_only_during_setup',
    'core::plugin::tests::developer_mode_rechecks_install_update_activation_and_offline_restore',
    'core::plugin::tests::uncommitted_install_is_recovered_after_restart',
  ],
  plugins: ['--ignored', 'core::database::package_schema_tests::'],
  beta: ['--ignored', '--exact', 'core::database::migrations::tests::upgrade_released_database'],
  performance: ['--ignored', '--nocapture', 'core_database_ten_thousand_chinese_notes_baseline'],
};
if (!Object.hasOwn(filters, suite)) throw new Error('Unknown Android database test suite.');
const paths = [];
const folders = [];
const env = ['TMPDIR=' + directory];
if (suite === 'performance' && process.env.ISLUNE_PERF_SQLCIPHER === '1') {
  env.push('ISLUNE_PERF_SQLCIPHER=1');
}
function folder(name) {
  device('shell', 'mkdir', name);
  folders.unshift(name);
}
function push(source, destination) {
  paths.push(destination);
  device('push', source, destination);
}
folder(directory);
try {
  const binary = directory + '/database-tests';
  push(executable, binary);
  device('shell', 'chmod', '700', binary);

  // Only transfer the generated fixture and known package files. No arbitrary
  // checkout paths or environment values are interpolated into shell commands.
  if (suite === 'plugins' || (suite === 'beta' && process.env.ISLUNE_TEST_PLUGINS)) {
    const remote = directory + '/plugins';
    folder(remote);
    const root = process.env.ISLUNE_TEST_PLUGINS;
    for (const name of ['task-list', 'fragments', 'notes', 'subscriptions', 'whiteboard']) {
      folder(remote + '/' + name);
      folder(remote + '/' + name + '/database');
      const files = ['manifest.json', 'database/schema.json', 'engine.wasm'];
      if (existsSync(join(root, name, 'settings.json'))) files.push('settings.json');
      if (suite === 'plugins') files.push('database/schema.previous.json');
      for (const file of files) push(join(root, name, file), remote + '/' + name + '/' + file);
    }
    env.push(
      'ISLUNE_TEST_PLUGINS=' + remote,
      'ISLUNE_TEST_PACKAGE=' + remote + '/task-list',
      'ISLUNE_TEST_NOTES_PLUGIN=' + remote + '/notes',
    );
  }
  if (suite === 'plugins') {
    push(process.env.ISLUNE_TEST_PLUGIN_HISTORY, directory + '/schemas.json');
    env.push('ISLUNE_TEST_PLUGIN_HISTORY=' + directory + '/schemas.json');
  }
  if (suite === 'beta') {
    for (const file of ['history.json', 'beta.db', 'beta.islune-backup']) {
      push(join(process.env.ISLUNE_TEST_BETA_DIR, file), directory + '/' + file);
    }
    env.push('ISLUNE_TEST_BETA_DIR=' + directory);
    // Opening a read-only WAL fixture may still create SQLite sidecars.
    paths.push(directory + '/beta.db-shm', directory + '/beta.db-wal', directory + '/verified');
  }
  execFileSync(
    adb,
    ['-s', serial, 'shell', 'env', ...env, binary, '--test-threads=1', ...filters[suite]],
    { stdio: 'inherit', windowsHide: true },
  );
  if (suite === 'beta' && device('shell', 'cat', directory + '/verified') !== 'ok') {
    throw new Error('Missing Android upgrade result');
  }
} finally {
  device('shell', 'rm', '-f', ...paths);
  device('shell', 'rmdir', ...folders);
}
