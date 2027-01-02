import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it, expect } from 'vitest';
import { PLUGIN_SYSTEM } from '../packages/plugin-protocol/src/system';

it('keeps product IDs out of desktop, mobile and shared UI runtime paths', () => {
  const roots = [
    'apps/desktop/src',
    'apps/mobile/src',
    'packages/ui/src',
    'apps/desktop/src-tauri/src',
  ];
  const offenders: string[] = [];
  for (const root of roots) {
    for (const path of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (
        !/\.(tsx?|css|rs)$/.test(path) ||
        /(?:\.test\.tsx?|tests?\.rs|performance\.rs)$|[\\/]tests[\\/]/.test(path)
      )
        continue;
      const file = join(root, path);
      const source = readFileSync(file, 'utf8').replace(
        /#\[cfg\(test\)\]\s*mod \w*tests\s*\{[\s\S]*/,
        '',
      );
      if (/official\.[a-z][a-z0-9-]*/.test(source)) offenders.push(file);
    }
  }
  expect(offenders).toEqual([]);
});

it('keeps the system version separate from plugin releases', () => {
  expect(PLUGIN_SYSTEM).toEqual({ name: 'Islune Plugin System', version: '1.1' });
});

it('builds the desktop app without knowing any plugin packages or catalog files', () => {
  for (const file of [
    'scripts/native.mjs',
    'scripts/desktop-setup.mjs',
    'apps/desktop/setup/src-tauri/src/windows.rs',
    'apps/desktop/src-tauri/tauri.conf.json',
  ]) {
    expect(readFileSync(file, 'utf8'), file).not.toMatch(
      /official[.-]|ISLUNE_OFFICIAL_PLUGIN|\.islune-plugin|Islune-plugins/,
    );
  }
  const workflow = readFileSync('.github/workflows/desktop-release.yml', 'utf8');
  const build = workflow.split('\n  build:\n')[1].split(/\n  [\w-]+:\n/)[0];
  expect(build).toContain('pnpm build:desktop');
  expect(build).not.toMatch(
    /PLUGIN_TAG|PLUGIN_DIR|validate-plugins|\.islune-plugin|verify-catalog/,
  );
  expect(workflow).toContain('validate-plugins');
  expect(workflow).toContain('needs: [plan, build, verify-catalog]');
  expect(workflow).toContain("needs.verify-catalog.result == 'success'");
  const validator = readFileSync('.github/scripts/desktop-release.mjs', 'utf8');
  expect(validator).not.toMatch(/official\.[a-z][a-z0-9-]*/);
  expect(validator).toContain('plugin-distribution.json');
  expect(existsSync('apps/desktop/src-tauri/src/core/database/legacy_storage.rs')).toBe(false);
});

it('verifies a signed catalog from a configurable publisher and rejects modified packages', () => {
  const root = mkdtempSync(join(tmpdir(), 'islune-catalog-'));
  const write = (name: string, data: string) => writeFileSync(join(root, name), data);
  const hash = (data: string) => createHash('sha256').update(data).digest('hex');
  const tag = 'plugins-2026-12-13';
  const validate = () =>
    spawnSync(
      process.execPath,
      [resolve('.github/scripts/desktop-release.mjs'), 'validate-plugins', root, tag],
      { cwd: root, encoding: 'utf8' },
    );
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    mkdirSync(join(root, 'apps/desktop/src-tauri'), { recursive: true });
    write(
      'apps/desktop/src-tauri/plugin-distribution.json',
      JSON.stringify({
        publicKey: publicKey
          .export({ type: 'spki', format: 'der' })
          .subarray(-32)
          .toString('base64'),
        prefix: 'example.',
        catalog: 'catalog.json',
      }),
    );
    const metadata = {
      id: 'example.library',
      version: '3.1.4',
      systemVersion: '1.0',
      minimumHostVersion: '0.0.0',
      name: 'Library',
      nameEn: 'Library',
      description: 'Books',
    };
    const catalog = JSON.stringify({ schemaVersion: 1, releaseTag: tag, plugins: [metadata] });
    write('catalog.json', catalog);
    const asset = 'example.library-3.1.4.islune-plugin';
    write(asset, 'abc');
    const manifest = JSON.stringify({
      schemaVersion: 2,
      version: tag,
      beta: false,
      releaseDate: '2026-12-13',
      officialCatalogSha256: hash(catalog),
      plugins: [{ ...metadata, asset, size: 3, sha256: hash('abc') }],
    });
    write('manifest.json', manifest);
    write('manifest.json.sig', sign(null, Buffer.from(manifest), privateKey).toString('base64'));
    const valid = validate();
    expect(valid.status, valid.stderr).toBe(0);
    // Even a correctly signed archive must agree with the catalog's target devices.
    const checkPlatforms = (listed: string[], packaged: string[]) => {
      const entry = JSON.parse(catalog);
      entry.plugins[0].platforms = listed;
      const content = JSON.stringify(entry);
      const release = JSON.parse(manifest);
      release.officialCatalogSha256 = hash(content);
      release.plugins[0].platforms = packaged;
      const bytes = JSON.stringify(release);
      write('catalog.json', content);
      write('manifest.json', bytes);
      write('manifest.json.sig', sign(null, Buffer.from(bytes), privateKey).toString('base64'));
      return validate();
    };
    expect(checkPlatforms(['desktop'], ['desktop']).status).toBe(0);
    expect(checkPlatforms(['mobile'], ['desktop']).stderr).toContain('Plugin metadata differs');
    expect(checkPlatforms(['mobile', 'mobile'], ['mobile', 'mobile']).stderr).toContain(
      'Invalid plugin platforms',
    );
    write('catalog.json', catalog);
    const mismatch = manifest.replace('"systemVersion":"1.0"', '"systemVersion":"2.0"');
    write('manifest.json', mismatch);
    write('manifest.json.sig', sign(null, Buffer.from(mismatch), privateKey).toString('base64'));
    expect(validate().stderr).toContain('Plugin metadata differs');
    const incompatible = catalog.replace('"systemVersion":"1.0"', '"systemVersion":"2.0"');
    const unsupported = mismatch.replace(hash(catalog), hash(incompatible));
    write('catalog.json', incompatible);
    write('manifest.json', unsupported);
    write('manifest.json.sig', sign(null, Buffer.from(unsupported), privateKey).toString('base64'));
    expect(validate().stderr).toContain('Unsupported plugin system version');
    write('catalog.json', catalog);
    write('manifest.json', manifest);
    write('manifest.json.sig', sign(null, Buffer.from(manifest), privateKey).toString('base64'));
    write(asset, 'xyz');
    expect(validate().stderr).toContain('failed verification');
    write('manifest.json', manifest + ' ');
    expect(validate().stderr).toContain('signature is invalid');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('keeps widget and page styling independent of package identifiers', () => {
  const roots = ['apps/desktop/src', 'apps/mobile/src', 'packages/ui/src'];
  const violations: string[] = [];
  for (const root of roots) {
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.css')) continue;
      const rules = readFileSync(join(root, file), 'utf8');
      if (
        /\.example-card\s*\[data-(?:id|plugin)\s*=|\.(?:task-list-page|tasks-panel|note-resources|sample-(?:note|cost|board)|task-completion|board-preview)\b/.test(
          rules,
        )
      )
        violations.push(file);
    }
  }
  expect(violations).toEqual([]);
});

it('runs the host tests without compiling legacy business handlers', () => {
  for (const name of [
    'database/mod.rs',
    'database/query.rs',
    'database/records.rs',
    'services/mod.rs',
    'services/notifications.rs',
  ]) {
    const source = readFileSync(join('apps/desktop/src-tauri/src/core', name), 'utf8');
    expect(source).not.toMatch(
      /workspace-v0|legacy_(?:storage|request|dispatch|insert|update|archive|merge)|fixture_notifications/,
    );
  }
});
