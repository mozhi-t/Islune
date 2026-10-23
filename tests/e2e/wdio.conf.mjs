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
async function waitForPort(port) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const opened = await new Promise((resolve) => {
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
    if (opened) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('tauri-driver did not start on port 4444');
}
function stopDriver() {
  driver?.kill();
  driver = undefined;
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
  mochaOpts: { ui: 'bdd', timeout: 90000 },
  waitforTimeout: 20000,
  connectionRetryTimeout: 30000,
  connectionRetryCount: 1,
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
  async beforeSession() {
    const binary =
      process.env.TAURI_DRIVER ??
      join(
        homedir(),
        '.cargo',
        'bin',
        process.platform === 'win32' ? 'tauri-driver.exe' : 'tauri-driver',
      );
    const args = ['--port', '4444'];
    if (process.env.TAURI_NATIVE_DRIVER)
      args.push('--native-driver', process.env.TAURI_NATIVE_DRIVER);
    driver = spawn(binary, args, {
      stdio: 'inherit',
      windowsHide: true,
      env: { ...process.env, ISLUNE_DATA_DIR: dataDirectory ?? process.env.ISLUNE_DATA_DIR },
    });
    driver.once('error', (error) =>
      console.error('tauri-driver could not be started:', error.message),
    );
    await waitForPort(4444);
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
