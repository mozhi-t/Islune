import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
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
const dist =
  process.env.ISLUNE_INSTALLER_OUTPUT || fileURLToPath(new URL('../dist/', import.meta.url));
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
if (mode === 'dev') env.ISLUNE_SUPERVISE_DEV = '1';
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
    const runtimeEnv = prepareWindowsDatabase({ desktop, env: buildEnv, output, createsBundle });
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
