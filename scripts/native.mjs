import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowsBuildEnv } from './windows-build-env.mjs';

const mode = process.argv[2];
if (!['dev', 'build', 'bundle'].includes(mode))
  throw new Error('Usage: node scripts/native.mjs dev|build|bundle');
const desktop = fileURLToPath(new URL('../apps/desktop/', import.meta.url));
const cargoBin = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin');
const cli = join(desktop, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
if (!existsSync(cli)) throw new Error('请先运行 pnpm install');
const args = process.argv.slice(3);
const help = args.some((arg) => ['--help', '-h'].includes(arg));
const env = {
  ...process.env,
  PATH: [cargoBin, dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
};
if (mode === 'dev') env.ISLUNE_SUPERVISE_DEV = '1';
const officialDirectory = resolve(
  process.env.ISLUNE_OFFICIAL_PLUGIN_DIR || join(desktop, '../../dist/official-plugins'),
);
if (mode === 'dev' || args.includes('--debug')) {
  if (existsSync(join(officialDirectory, 'manifest.json')))
    env.ISLUNE_OFFICIAL_PLUGIN_DIR = officialDirectory;
  else env.VITE_ISLUNE_LEGACY_PLUGIN_PREVIEW = '1';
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
  const { plugins } = JSON.parse(readFileSync(manifestPath, 'utf8'));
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
  const resources = Object.fromEntries(
    ['manifest.json', 'manifest.json.sig', ...assets].map((name) => {
      const input = join(officialDirectory, name);
      if (!existsSync(input)) throw new Error(`签名发布目录缺少随安装器附带的官方插件文件 ${name}`);
      return [input, `official-plugins/${name}`];
    }),
  );
  args.push('--config', JSON.stringify({ bundle: { resources } }));
}
const compile = mode !== 'bundle' && !help;
const child = spawn(process.execPath, [cli, mode, ...args], {
  cwd: desktop,
  env: compile ? windowsBuildEnv(env) : env,
  stdio: 'inherit',
  windowsHide: true,
});
child.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
