import { spawn } from 'node:child_process';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';

const root = fileURLToPath(new URL('../../', import.meta.url));
const executable =
  process.env.ISLUNE_E2E_BINARY ??
  join(root, 'target/debug', process.platform === 'win32' ? 'islune.exe' : 'islune');
let driver;
let dataDirectory;
const driverName = process.platform === 'win32' ? 'tauri-driver.exe' : 'tauri-driver';
const bundledDriver = join(root, '.tools/native-driver/bin', driverName);
const bundledEdgeDriver = join(root, '.tools/webdriver/msedgedriver.exe');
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
async function waitForPort(port) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await portOpen(port)) return;
    if (driver?.exitCode !== null)
      throw new Error('tauri-driver exited before accepting a session');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`tauri-driver did not start on port ${port}`);
}
function stopDriver() {
  const child = driver;
  driver = undefined;
  if (!child || child.exitCode !== null) return;
  // tauri-driver owns a Windows kill-on-close Job. Unix tauri-driver handles
  // SIGTERM to stop its native driver. Stop only the process this runner created.
  child.kill();
  return new Promise((resolve) => {
    const timeout = setTimeout(resolve, 5000);
    child.once('exit', () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}
export const config = {
  hostname: '127.0.0.1',
  port: 4444,
  path: '/',
  specs: [join(root, 'tests/e2e/native/**/*.e2e.mjs')],
  maxInstances: 1,
  logLevel: 'warn',
  framework: 'mocha',
  reporters: ['spec'],
  mochaOpts: { ui: 'bdd', timeout: 120000 },
  waitforTimeout: 20000,
  connectionRetryTimeout: 60000,
  // Retrying POST /session while the first launch is still alive would trigger the
  // normal application's single-instance guard and obscure the original failure.
  connectionRetryCount: 0,
  capabilities: [{ 'tauri:options': { application: resolve(executable) } }],
  async onPrepare() {
    if (process.platform === 'darwin')
      throw new Error(
        'Manual tauri-driver configuration supports Windows and Linux; macOS receives a compile check.',
      );
    if (!existsSync(executable))
      throw new Error(
        'Build the normal debug desktop application with pnpm --filter @islune/desktop tauri build --debug --no-bundle first.',
      );
    const base = join(root, '.test-runtime');
    await mkdir(base, { recursive: true });
    dataDirectory = await mkdtemp(join(base, 'native-'));
    process.env.ISLUNE_DATA_DIR = dataDirectory;
    console.log(`Native E2E data directory: ${dataDirectory}`);
  },
  async beforeSession(_config, _capabilities, specs) {
    // Each onboarding spec needs a brand-new vault even in a full suite run.
    // Keep that same directory when the spec restarts the desktop session.
    if (
      !dataDirectory &&
      specs?.some((spec) => /[\\/]onboarding(-source)?\.e2e\.mjs$/.test(spec))
    ) {
      dataDirectory = await mkdtemp(join(root, '.test-runtime', 'native-onboarding-'));
      process.env.ISLUNE_DATA_DIR = dataDirectory;
      console.log(`First launch data directory: ${dataDirectory}`);
    }
    for (const port of [4444, 4445])
      if (await portOpen(port))
        throw new Error(
          `Native test port ${port} is already in use; no existing process was stopped`,
        );
    const binary =
      process.env.TAURI_DRIVER ??
      (existsSync(bundledDriver) ? bundledDriver : join(homedir(), '.cargo', 'bin', driverName));
    if (!existsSync(binary))
      throw new Error(
        'tauri-driver is missing; run scripts/setup-native-driver.ps1 or set TAURI_DRIVER',
      );
    const args = ['--port', '4444'];
    const nativeDriver =
      process.env.TAURI_NATIVE_DRIVER ||
      (process.platform === 'win32' && existsSync(bundledEdgeDriver)
        ? bundledEdgeDriver
        : undefined);
    if (nativeDriver) args.push('--native-driver', nativeDriver);
    driver = spawn(binary, args, {
      stdio: 'inherit',
      windowsHide: true,
      env: { ...process.env, ISLUNE_DATA_DIR: dataDirectory ?? process.env.ISLUNE_DATA_DIR },
    });
    driver.once('error', (error) =>
      console.error('tauri-driver could not be started:', error.message),
    );
    await waitForPort(4444);
    await waitForPort(4445);
  },
  async afterTest(_test, _context, { passed }) {
    if (!passed) {
      await mkdir(join(root, 'test-results/native'), { recursive: true });
      await browser.saveScreenshot(join(root, 'test-results/native', `failure-${Date.now()}.png`));
    }
  },
  afterSession: stopDriver,
  onComplete: stopDriver,
};
process.once('exit', stopDriver);
process.once('SIGINT', stopDriver);
process.once('SIGTERM', stopDriver);
