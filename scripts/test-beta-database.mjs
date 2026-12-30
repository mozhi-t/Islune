// Exercise the actual release without linking historical implementation code
// into the app. Work only in our own newly-created temporary directory.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const release = '881de31f69acf77afdde9ce65fc2da85876e5627'; // v0.1.1-beta.2
const [emulator] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), 'islune-beta-'));
const source = join(dir, 'source');
const archive = join(dir, 'source.tar');
const options = {
  stdio: 'inherit',
  env: { ...process.env, ISLUNE_TEST_BETA_DIR: dir },
};
const cargo = (manifest, test, target) =>
  execFileSync(
    process.execPath,
    [
      'scripts/rust.mjs',
      'test',
      '--manifest-path',
      manifest,
      '--locked',
      '-p',
      'islune',
      '--lib',
      '--',
      '--ignored',
      '--exact',
      test,
    ],
    { ...options, env: { ...options.env, CARGO_TARGET_DIR: target } },
  );
try {
  mkdirSync(source);
  execFileSync('git', ['archive', '--format=tar', '-o', archive, release], options);
  execFileSync('tar', ['-xf', archive, '-C', source], options);
  appendFileSync(
    join(source, 'apps/desktop/src-tauri/src/core/database/mod.rs'),
    '\n' + readFileSync('tests/fixtures/database/export-beta.rs', 'utf8'),
  );
  const target = resolve(process.env.CARGO_TARGET_DIR ?? 'target');
  cargo(
    join(source, 'Cargo.toml'),
    'core::database::export_beta_workspace_for_migration_test',
    process.env.ISLUNE_BETA_TARGET ?? target,
  );
  readFileSync(join(dir, 'history.json'));
  if (emulator) {
    execFileSync(
      process.execPath,
      ['scripts/test-android-database.mjs', emulator, 'beta'],
      options,
    );
  } else {
    cargo(
      resolve('Cargo.toml'),
      'core::database::migrations::tests::upgrade_released_database',
      target,
    );
    if (readFileSync(join(dir, 'verified'), 'utf8') !== 'ok')
      throw new Error('Missing test result');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
