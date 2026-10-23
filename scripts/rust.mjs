import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cargoBin = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin');
const local = join(cargoBin, process.platform === 'win32' ? 'cargo.exe' : 'cargo');
const child = spawn(existsSync(local) ? local : 'cargo', process.argv.slice(2), {
  cwd: fileURLToPath(new URL('../', import.meta.url)),
  env: { ...process.env, PATH: [cargoBin, process.env.PATH].filter(Boolean).join(delimiter) },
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
