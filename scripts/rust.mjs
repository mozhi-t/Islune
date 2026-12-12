import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowsBuildEnv } from './windows-build-env.mjs';

const cargoBin = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin');
const local = join(cargoBin, process.platform === 'win32' ? 'cargo.exe' : 'cargo');
const args = process.argv.slice(2);
const command = args.find((arg) => !arg.startsWith('+'));
const compile =
  ['build', 'check', 'test', 'clippy', 'run', 'bench', 'doc', 'rustc'].includes(command) &&
  !args.some((arg) => ['--help', '-h'].includes(arg));
const env = { ...process.env, PATH: [cargoBin, process.env.PATH].filter(Boolean).join(delimiter) };
const child = spawn(existsSync(local) ? local : 'cargo', args, {
  cwd: fileURLToPath(new URL('../', import.meta.url)),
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
