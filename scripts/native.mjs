import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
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
const env = {
  ...process.env,
  PATH: [cargoBin, dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
};
if (mode === 'dev') env.ISLUNE_SUPERVISE_DEV = '1';
const compile = mode !== 'bundle' && !args.some((arg) => ['--help', '-h'].includes(arg));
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
