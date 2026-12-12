import { spawn, execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const executable = resolve(process.env.ISLUNE_RELEASE_EXE ?? '.missing-release-executable');
const reportDirectory = resolve(process.env.ISLUNE_RELEASE_REPORT_DIR ?? '.missing-release-report');
const sentinel = resolve(process.env.ISLUNE_RELEASE_SENTINEL ?? '.missing-release-sentinel');
const appConfig = JSON.parse(readFileSync(join(root, 'apps/desktop/src-tauri/tauri.conf.json')));
const dataDirectory = join(process.env.APPDATA ?? '.missing-appdata', appConfig.identifier);
let driver;

async function portOpen(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function stopDriver() {
  const child = driver;
  driver = undefined;
  if (!child || child.exitCode !== null) return;
  child.kill(); // tauri-driver's kill-on-close Windows Job owns its descendants.
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function noReparseAncestor(path) {
  for (let current = resolve(path); ; current = dirname(current)) {
    if (existsSync(current) && lstatSync(current).isSymbolicLink())
      throw new Error(`Refusing reparse path: ${current}`);
    if (dirname(current) === current) break;
  }
}

export const config = {
  hostname: '127.0.0.1',
  port: 4454,
  path: '/',
  specs: [join(root, 'tests/e2e/release/readonly.e2e.mjs')],
  maxInstances: 1,
  logLevel: 'warn',
  framework: 'mocha',
  reporters: ['spec'],
  mochaOpts: { ui: 'bdd', timeout: 90000 },
  waitforTimeout: 20000,
  connectionRetryTimeout: 60000,
  connectionRetryCount: 0,
  capabilities: [{ 'tauri:options': { application: executable } }],
  async onPrepare() {
    if (process.platform !== 'win32') throw new Error('Release installer smoke is Windows only');
    const privateRun = join(root, '.test-runtime', 'installer-');
    if (
      !reportDirectory.startsWith(privateRun) ||
      !/^installer-[0-9a-f-]{36}$/i.test(reportDirectory.split(/[\\/]/).at(-1)) ||
      executable !== join(reportDirectory, 'app/islune.exe')
    )
      throw new Error('Run through run-installer.ps1 with a fresh private installation');
    if (!existsSync(executable)) throw new Error('Installed Release executable is missing');
    noReparseAncestor(executable);
    noReparseAncestor(sentinel);
    if (
      dirname(sentinel).toLowerCase() !== resolve(dataDirectory).toLowerCase() ||
      !/^installer-sentinel-[0-9a-f-]{36}\.txt$/i.test(sentinel.split(/[\\/]/).at(-1))
    )
      throw new Error('Fresh appData sentinel is missing or invalid');
    const entries = readdirSync(dataDirectory);
    if (
      entries.length !== 1 ||
      join(dataDirectory, entries[0]).toLowerCase() !== sentinel.toLowerCase()
    )
      throw new Error('Default appData is not fresh; refusing Release launch');
    const localData = join(
      process.env.LOCALAPPDATA ?? '.missing-localappdata',
      appConfig.identifier,
    );
    noReparseAncestor(localData);
    if (
      existsSync(localData) &&
      readdirSync(localData).some((entry) => entry.toLowerCase() !== 'logs')
    )
      throw new Error('Existing Local app data detected; refusing Release launch');
    const count = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        '@(Get-CimInstance Win32_Process -Filter "Name=\'islune.exe\'").Count',
      ],
      { encoding: 'utf8', windowsHide: true },
    ).trim();
    if (count !== '0')
      throw new Error('Another islune.exe process exists; no Release launch attempted');
    delete process.env.ISLUNE_DATA_DIR;
    delete process.env.ISLUNE_E2E_BINARY;
    await mkdir(reportDirectory, { recursive: true });
  },
  async beforeSession() {
    for (const port of [4454, 4455])
      if (await portOpen(port))
        throw new Error(`Port ${port} is occupied; no existing process was stopped`);
    const binary =
      process.env.TAURI_DRIVER ??
      (existsSync(join(root, '.tools/native-driver/bin/tauri-driver.exe'))
        ? join(root, '.tools/native-driver/bin/tauri-driver.exe')
        : join(homedir(), '.cargo/bin/tauri-driver.exe'));
    const nativeDriver =
      process.env.TAURI_NATIVE_DRIVER ?? join(root, '.tools/webdriver/msedgedriver.exe');
    if (!existsSync(binary) || !existsSync(nativeDriver))
      throw new Error('Prepare tauri-driver and matching msedgedriver first');
    driver = spawn(
      binary,
      ['--port', '4454', '--native-port', '4455', '--native-driver', nativeDriver],
      { stdio: 'inherit', windowsHide: true, env: process.env },
    );
    driver.once('error', (error) => console.error('Release driver failed:', error.message));
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if ((await portOpen(4454)) && (await portOpen(4455))) return;
      if (driver.exitCode !== null) throw new Error('Release tauri-driver exited');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('Release tauri-driver did not start');
  },
  async afterTest(_test, _context, { passed }) {
    if (!passed) await browser.saveScreenshot(join(reportDirectory, 'readonly-failure.png'));
  },
  afterSession: stopDriver,
  onComplete: stopDriver,
};
process.once('exit', stopDriver);
process.once('SIGINT', stopDriver);
process.once('SIGTERM', stopDriver);
