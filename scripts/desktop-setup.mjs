import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

function option(args, name, short) {
  const exact = args.findIndex((arg) => arg === name || arg === short);
  return exact >= 0
    ? args[exact + 1]
    : args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
}

function run(command, args, cwd, env, capture = false) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed with exit code ${result.status}`);
  return result.stdout;
}

export function desktopBundleOutput({ args, desktop, env }) {
  const target = desktopTarget(args);
  const debug = args.some((arg) => ['-d', '--debug'].includes(arg));
  const metadata = JSON.parse(
    run(
      'cargo',
      ['metadata', '--format-version', '1', '--no-deps', '--locked'],
      desktop,
      env,
      true,
    ),
  );
  const directory = join(
    metadata.target_directory,
    ...(target ? [target] : []),
    debug ? 'debug' : 'release',
  );
  return { directory, target, debug };
}

export function desktopTarget(args) {
  return option(args, '--target', '-t');
}

export function prepareDesktopSetup({ args, cli, desktop, env, output }) {
  const platform = process.platform;
  const { directory, target, debug } = output;
  const bundleStart = args.findIndex((arg) => arg === '--bundles' || arg === '-b');
  const bundleEnd = args.findIndex((arg, index) => index > bundleStart && arg.startsWith('-'));
  const requested =
    bundleStart === -1
      ? option(args, '--bundles', '-b')?.split(',')
      : args
          .slice(bundleStart + 1, bundleEnd === -1 ? args.length : bundleEnd)
          .flatMap((value) => value.split(','));
  const nativeTarget = { win32: 'nsis', darwin: 'app', linux: 'appimage' }[platform];
  if (
    !nativeTarget ||
    (requested?.length &&
      !requested.includes(nativeTarget) &&
      !(platform === 'darwin' && requested.includes('dmg')))
  )
    return;
  if (platform === 'darwin' && requested?.includes('dmg')) {
    const targets = [...new Set(requested.map((value) => (value === 'dmg' ? 'app' : value)))];
    if (bundleStart === -1) {
      const optionIndex = args.findIndex((arg) => arg.startsWith('--bundles='));
      args.splice(optionIndex, 1, '--bundles', ...targets);
    } else {
      args.splice(
        bundleStart + 1,
        bundleEnd === -1 ? args.length - bundleStart - 1 : bundleEnd - bundleStart - 1,
        ...targets,
      );
    }
  }
  if (target && !target.includes({ win32: 'windows', darwin: 'apple', linux: 'linux' }[platform])) {
    throw new Error('请在目标桌面平台上构建 Islune 安装包');
  }

  const setup = join(desktop, 'setup');
  const flags = [
    ...(debug ? ['--debug'] : []),
    ...(target ? ['--target', target] : []),
    ...args.filter((arg) => ['--ci', '--no-sign', '--skip-stapling'].includes(arg)),
  ];
  const tauri = (subcommand, ...options) =>
    run(process.execPath, [cli, subcommand, ...flags, ...options], setup, env);
  run(
    process.execPath,
    [join(desktop, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'vite.config.ts'],
    setup,
    env,
  );
  tauri('build', '--no-bundle');

  if (platform === 'win32') {
    const binary = join(directory, 'islune-setup.exe');
    if (!existsSync(binary)) throw new Error('缺少生成的 Islune 安装界面程序');
    return { binary, resources: { [binary]: 'islune-setup.exe' } };
  }

  return {
    finish() {
      const staging = mkdtempSync(join(tmpdir(), 'islune-setup-'));
      try {
        if (platform === 'darwin') {
          const appDirectory = join(directory, 'bundle', 'macos');
          const compressApp = (app, name) => {
            const archive = join(staging, name);
            run(
              '/usr/bin/ditto',
              ['-c', '-k', '--sequesterRsrc', '--keepParent', app, archive],
              setup,
              env,
            );
            return archive;
          };
          const program = compressApp(join(appDirectory, 'Islune.app'), 'program.zip');
          tauri(
            'bundle',
            '--bundles',
            'app',
            '--config',
            JSON.stringify({ productName: '卸载 Islune' }),
          );
          const uninstaller = compressApp(join(appDirectory, '卸载 Islune.app'), 'uninstaller.zip');
          tauri(
            'bundle',
            '--bundles',
            'dmg',
            '--config',
            resourceConfig({
              [program]: 'program.zip',
              [uninstaller]: 'uninstaller.zip',
            }),
          );
        } else {
          const outputDirectory = join(directory, 'bundle', 'appimage');
          const compressImage = (name) => {
            const stagedImage = join(staging, name);
            copyFileSync(findImage(outputDirectory), stagedImage);
            // Keep embedded images opaque to the outer AppImage's ELF dependency scanner.
            run('gzip', ['-1', stagedImage], setup, env);
            return `${stagedImage}.gz`;
          };
          // Each Tauri AppImage bundle replaces this directory, so stage each payload first.
          const program = compressImage('Islune.AppImage');
          tauri('bundle', '--bundles', 'appimage');
          const uninstaller = compressImage('islune-uninstall.AppImage');
          tauri(
            'bundle',
            '--bundles',
            'appimage',
            '--config',
            resourceConfig({
              [program]: 'Islune.AppImage.gz',
              [uninstaller]: 'islune-uninstall.AppImage.gz',
            }),
          );
          const bundled = findImage(outputDirectory);
          renameSync(bundled, bundled.replace(/\.AppImage$/, '-setup.AppImage'));
        }
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
    },
  };
}

const installerTypes = [
  ['nsis', /-setup\.exe$/i],
  ['msi', /\.msi$/i],
  ['dmg', /\.dmg$/i],
  ['appimage', /-setup\.AppImage$/i],
  ['deb', /\.deb$/i],
  ['rpm', /\.rpm$/i],
];

export function publishDesktopInstallers(output, dist, startedAt) {
  for (const [type, filename] of installerTypes) {
    const folder = join(output.directory, 'bundle', type);
    if (!existsSync(folder)) continue;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isFile() || !filename.test(entry.name)) continue;
      const source = join(folder, entry.name);
      const stats = statSync(source);
      if (stats.mtimeMs < startedAt) continue;

      mkdirSync(dist, { recursive: true });
      const destination = join(dist, entry.name);
      const temporary = join(dist, `.islune-installer-${randomUUID()}.tmp`);
      try {
        copyFileSync(source, temporary);
        if (process.platform !== 'win32') chmodSync(temporary, stats.mode & 0o777);
        renameSync(temporary, destination);
      } finally {
        rmSync(temporary, { force: true });
      }
      console.log(`Installer written to ${destination}`);
    }
  }
}

function resourceConfig(resources) {
  return JSON.stringify({ bundle: { resources } });
}

function findImage(directory) {
  const images = readdirSync(directory).filter((name) => name.endsWith('.AppImage'));
  if (images.length !== 1) throw new Error(`无法在 ${directory} 定位本次生成的 AppImage`);
  return join(directory, images[0]);
}
