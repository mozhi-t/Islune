import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';

const cli = resolve('.github/scripts/desktop-release.mjs');
const tag = 'v2.0.0-beta.1';
const androidHome = process.env.ANDROID_HOME ?? '';
const tools = join(androidHome, 'build-tools', '36.0.0');
const androidJar = join(androidHome, 'platforms', 'android-36', 'android.jar');

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'islune-release-'));
  const write = (file: string, value: string) => {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), value);
  };
  const env: NodeJS.ProcessEnv = { ...process.env, GITHUB_REPOSITORY: 'mozhi-t/Islune' };
  delete env.ISLUNE_RELEASE_SIGNING_KEY;
  delete env.ISLUNE_ANDROID_CERT_SHA256;
  const run = (file: string, ...args: string[]) =>
    execFileSync(file, args, {
      cwd: root,
      env,
      windowsHide: true,
      stdio: 'pipe',
      encoding: 'utf8',
    });
  const command = (...args: string[]) => run(process.execPath, cli, ...args);
  const prepare = () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const bytes = publicKey
      .export({ type: 'spki', format: 'der' })
      .subarray(-32)
      .toString('hex')
      .match(/../g)!;
    write(
      'apps/desktop/src-tauri/src/desktop_updates/feed.rs',
      'const RELEASE_PUBLIC_KEY: [u8; 32] = [' +
        bytes.map((byte) => '0x' + byte + ',').join(' ') +
        '];',
    );
    env.ISLUNE_RELEASE_SIGNING_KEY = privateKey
      .export({ type: 'pkcs8', format: 'der' })
      .toString('base64');
    const notes = { added: ['Test'], fixed: [], other: [] };
    write(
      'releases/' + tag + '/manifest.json',
      JSON.stringify({
        schemaVersion: 2,
        version: tag,
        beta: true,
        releaseDate: '2026-12-31',
        changes: { 'zh-CN': notes, en: notes },
        installers: [],
      }),
    );
    for (const [os, archs, extensions] of [
      ['windows', ['x64', 'x86', 'arm64'], ['exe', 'msi']],
      ['linux', ['x64', 'arm64'], ['AppImage', 'deb', 'rpm']],
      ['macos', ['x64', 'arm64'], ['dmg']],
    ] as const) {
      for (const arch of archs) {
        const target = os + '-' + arch;
        extensions.forEach((extension, i) =>
          write(
            'build/' +
              target +
              '/Islune-' +
              tag +
              '-' +
              target +
              (i ? '' : '-setup') +
              '.' +
              extension,
            'desktop test data',
          ),
        );
      }
    }
  };
  return {
    root,
    env,
    run,
    command,
    prepare,
    write,
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

it('uses the desktop release version for Android, setup and workspace packages', () => {
  const readVersion = (path: string) => JSON.parse(readFileSync(path, 'utf8')).version as string;
  const config = resolve('apps/desktop/src-tauri/tauri.conf.json');
  const version = readVersion(config);
  expect(version).toMatch(/^\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?$/);
  for (const directory of ['apps/mobile/src-tauri', 'apps/desktop/setup/src-tauri']) {
    const source = readVersion(join(directory, 'tauri.conf.json'));
    expect(resolve(directory, source)).toBe(config);
  }
  for (const dir of ['.', 'apps/desktop', 'apps/mobile']) {
    expect(readVersion(join(dir, 'package.json'))).toBe(version);
  }
  const cargo = readFileSync('Cargo.toml', 'utf8');
  expect(cargo.match(/\[workspace\.package\][^[]*?version\s*=\s*"([^"]+)"/)?.[1]).toBe(version);
  for (const dir of ['apps/desktop', 'apps/mobile', 'apps/desktop/setup']) {
    expect(readFileSync(join(dir, 'src-tauri/Cargo.toml'), 'utf8')).toMatch(
      /^version\.workspace = true$/m,
    );
  }
});

it('keeps Android installers opt-in for desktop release drafts', () => {
  const { prepare, command, dispose } = workspace();
  try {
    prepare();
    command('sign', tag, 'build', 'stage', 'notes.md');
    expect(command('verify', tag, 'stage')).toContain('14 installers');
    expect(() => command('verify', tag, 'stage', '--android')).toThrow(/expected installer set/);
    expect(() =>
      command('collect', tag, 'android-arm64', 'build/android-arm64', 'test.apk'),
    ).toThrow(/ISLUNE_ANDROID_CERT_SHA256/);
  } finally {
    dispose();
  }
}, 30000);

it.runIf(androidHome && existsSync(androidJar) && existsSync(join(tools, 'lib', 'apksigner.jar')))(
  'includes only the intended signed APK pair and detects a replaced release file',
  () => {
    const { root, env, run, command, prepare, write, dispose } = workspace();
    try {
      const password = randomUUID();
      env.ISLUNE_TEST_PASSWORD = password;
      run(
        'keytool',
        '-genkeypair',
        '-alias',
        'test',
        '-keystore',
        'fixture.p12',
        '-keyalg',
        'EC',
        '-validity',
        '1',
        '-dname',
        'CN=Islune test fixture',
        '-storepass:env',
        'ISLUNE_TEST_PASSWORD',
      );
      write(
        'AndroidManifest.xml',
        '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="io.github.mozhit.islune.mobile" android:versionName="' +
          tag.slice(1) +
          '" android:versionCode="2000000"><uses-sdk android:minSdkVersion="29" android:targetSdkVersion="37"/><application android:hasCode="false" /></manifest>',
      );
      const signer = (...args: string[]) =>
        run('java', '-jar', join(tools, 'lib', 'apksigner.jar'), ...args);
      for (const [arch, abi] of [
        ['arm64', 'arm64-v8a'],
        ['x64', 'x86_64'],
      ]) {
        const target = 'android-' + arch;
        const apk = target + '.apk';
        const lib = 'lib/' + abi + '/libfixture.so';
        // These fixtures exercise APK metadata only and are never installed.
        write(lib, 'ABI marker');
        run(
          join(tools, 'aapt2'),
          'link',
          '--manifest',
          'AndroidManifest.xml',
          '-I',
          androidJar,
          '-o',
          target + '-raw.apk',
        );
        run(join(tools, 'aapt'), 'add', target + '-raw.apk', lib);
        run(join(tools, 'zipalign'), '-P', '16', '4', target + '-raw.apk', apk);
        signer('sign', '--ks', 'fixture.p12', '--ks-pass', 'env:ISLUNE_TEST_PASSWORD', apk);
        const digest = signer('verify', '--print-certs', apk).match(
          /certificate SHA-256 digest: ([a-f0-9]+)/i,
        )![1];
        if (arch === 'arm64') {
          env.ISLUNE_ANDROID_CERT_SHA256 = '0'.repeat(64);
          expect(() => command('collect', tag, target, 'build/' + target, apk)).toThrow(
            /certificate does not match/,
          );
          expect(() => command('collect', tag, 'android-x64', 'build/android-x64', apk)).toThrow(
            /architecture/,
          );
        }
        env.ISLUNE_ANDROID_CERT_SHA256 = digest;
        command('collect', tag, target, 'build/' + target, apk);
      }
      prepare();
      command('sign', tag, 'build', 'stage', 'notes.md', '--android');
      expect(command('verify', tag, 'stage', '--android')).toContain('16 installers');
      const notes = readFileSync(join(root, 'notes.md'), 'utf8');
      expect(notes).toContain('Islune-' + tag + '-android-arm64-setup.apk');
      expect(notes).toContain('Islune-' + tag + '-android-x64-setup.apk');
      write('stage/Islune-' + tag + '-android-x64-setup.apk.sig', 'changed');
      expect(() => command('verify', tag, 'stage', '--android')).toThrow(/signature verification/);
    } finally {
      dispose();
    }
  },
  90000,
);
