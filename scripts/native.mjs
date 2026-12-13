import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  desktopBundleOutput,
  desktopTarget,
  prepareDesktopSetup,
  publishDesktopInstallers,
} from './desktop-setup.mjs';
import { windowsBuildEnv } from './windows-build-env.mjs';
import { prepareWindowsDatabase, windowsRuntimeResources } from './windows-runtime.mjs';

const mode = process.argv[2];
if (!['dev', 'build', 'bundle'].includes(mode))
  throw new Error('Usage: node scripts/native.mjs dev|build|bundle');
const desktop = fileURLToPath(new URL('../apps/desktop/', import.meta.url));
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const cargoBin = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin');
const cli = join(desktop, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
if (!existsSync(cli)) throw new Error('请先运行 pnpm install');
const args = process.argv.slice(3);
const help = args.some((arg) => ['--help', '-h'].includes(arg));
const env = {
  ...process.env,
  PATH: [cargoBin, dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
};
const createsBundle = !help && mode !== 'dev' && !args.includes('--no-bundle');
let bundleResources = {};
if (mode === 'dev') env.ISLUNE_SUPERVISE_DEV = '1';
const officialDirectory = resolve(
  process.env.ISLUNE_OFFICIAL_PLUGIN_DIR || join(dist, 'official-plugins'),
);
if (
  (mode === 'dev' || args.includes('--debug')) &&
  existsSync(join(officialDirectory, 'manifest.json'))
) {
  env.ISLUNE_OFFICIAL_PLUGIN_DIR = officialDirectory;
}
if (
  !help &&
  mode !== 'dev' &&
  !args.includes('--no-bundle') &&
  (!args.includes('--debug') || existsSync(officialDirectory))
) {
  const manifestPath = join(officialDirectory, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error('请设置 ISLUNE_OFFICIAL_PLUGIN_DIR 指向包含全部五个官方插件的签名发布目录');
  }
  const { schemaVersion, plugins } = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const officialIds = ['notes', 'task-list', 'fragments', 'subscriptions', 'whiteboard'].map(
    (name) => `official.${name}`,
  );
  const assets = officialIds.map((id) => {
    const entry = Array.isArray(plugins) && plugins.find((plugin) => plugin?.id === id);
    if (
      !entry ||
      !/^\d+\.\d+\.\d+$/.test(entry.version) ||
      entry.asset !== `${id}-${entry.version}.islune-plugin`
    ) {
      throw new Error(`发布清单缺少 ${id} 的有效安装包`);
    }
    return entry.asset;
  });
  bundleResources = Object.fromEntries(
    [
      'manifest.json',
      'manifest.json.sig',
      ...(schemaVersion === 2 ? ['official-plugins.json'] : []),
      ...assets,
    ].map((name) => {
      const input = join(officialDirectory, name);
      if (!existsSync(input)) throw new Error(`签名发布目录缺少随安装器附带的官方插件文件 ${name}`);
      return [input, `official-plugins/${name}`];
    }),
  );
}
const compile = mode !== 'bundle' && !help;
const windows = process.platform === 'win32';
const windowsBuild = windows && mode === 'build' && !help;
const buildEnv = compile || createsBundle ? windowsBuildEnv(env, desktopTarget(args)) : env;
const output =
  createsBundle || windowsBuild ? desktopBundleOutput({ args, desktop, env: buildEnv }) : undefined;

function tauri(command, flags, environment) {
  return new Promise((resolveExit, reject) => {
    const child = spawn(process.execPath, [cli, command, ...flags], {
      cwd: desktop,
      env: environment,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.once('error', reject);
    child.once('exit', (code) => resolveExit(code ?? 1));
  });
}

function bundleFlags(buildFlags) {
  const result = [];
  for (let index = 0; index < buildFlags.length; index++) {
    const flag = buildFlags[index];
    if (flag === '--') break;
    if (flag === '--runner' || flag === '-r') {
      index++;
    } else if (flag !== '--ignore-version-mismatches' && !/^(-r\S|--runner=)/.test(flag)) {
      result.push(flag);
    }
  }
  return result;
}

try {
  let command = mode;
  let flags = args;
  if (windowsBuild) {
    const runtimeEnv = prepareWindowsDatabase({ desktop, env: buildEnv, output });
    // The installer can only reference the new application DLL after Cargo has linked it.
    const buildFlags = createsBundle ? ['--no-bundle', ...args] : args;
    process.exitCode = await tauri('build', buildFlags, runtimeEnv);
    command = createsBundle && process.exitCode === 0 ? 'bundle' : undefined;
    flags = bundleFlags(args);
  }
  if (command) {
    const setup = createsBundle
      ? prepareDesktopSetup({ args: flags, cli, desktop, env: buildEnv, output })
      : undefined;
    if (setup?.binary) buildEnv.ISLUNE_SETUP_BINARY = setup.binary;
    const resources = {
      ...(createsBundle ? { '../dist/': 'app/' } : {}),
      ...(windows && createsBundle ? windowsRuntimeResources(output, buildEnv) : {}),
      ...bundleResources,
      ...setup?.resources,
    };
    if (Object.keys(resources).length)
      flags.push('--config', JSON.stringify({ bundle: { resources } }));
    const bundleStartedAt = Date.now();
    const code = await tauri(command, flags, buildEnv);
    process.exitCode = code;
    if (code === 0 && createsBundle) {
      setup?.finish?.();
      publishDesktopInstallers(output, dist, bundleStartedAt);
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
