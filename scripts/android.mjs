import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const project = fileURLToPath(new URL('../apps/mobile/src-tauri/gen/android/', import.meta.url));
const app = 'io.github.mozhit.islune.mobile';
const windows = process.platform === 'win32';
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
const tool = (dir, name) => (sdk ? join(sdk, dir, windows ? name + '.exe' : name) : name);
const adb = tool('platform-tools', 'adb');
const emulator = tool('emulator', 'emulator');

function read(command, ...args) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    // Debug builds include native symbols and can take a while over USB.
    timeout: args.includes('install') ? 300_000 : 60_000,
  }).trim();
}

export function selectDevice(devices, options) {
  const online = devices.filter((d) => d.state === 'device');
  if (options.device) {
    const match = online.find((d) => d.serial === options.device);
    if (!match) throw new Error('指定的设备未连接或尚未授权，请检查 adb devices。');
    return match;
  }
  // Physical devices must be selected explicitly, even if only one is connected.
  const candidates = online.filter(
    (d) => /^emulator-\d+$/.test(d.serial) && (!options.avd || d.name === options.avd),
  );
  if (candidates.length > 1)
    throw new Error('有多台模拟器正在运行，请用 --avd 名称或 --device 序列号选择。');
  return candidates[0];
}

export function selectAvd(names, requested) {
  if (requested && names.includes(requested)) return requested;
  if (!requested) {
    if (names.length === 1) return names[0];
    const projectDevices = names.filter((s) => /^islune(?:$|[_-])/i.test(s));
    if (projectDevices.length === 1) return projectDevices[0];
  }
  throw new Error(
    names.length
      ? '请用 --avd 指定模拟器，可用设备有 ' + names.join('、')
      : '未找到模拟器，请先在 Android Studio 的 Device Manager 中创建设备。',
  );
}

function devices() {
  return read(adb, 'devices')
    .split(/\r?\n/)
    .flatMap((row) => {
      const [, serial, state] = /^(\S+)\s+(device|offline|unauthorized)\b/.exec(row) ?? [];
      if (!serial) return [];
      const name =
        state === 'device' && /^emulator-\d+$/.test(serial)
          ? read(adb, '-s', serial, 'emu', 'avd', 'name').split(/\r?\n/)[0].trim()
          : undefined;
      return [{ serial, state, name }];
    });
}

function available(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function startAvd(name, software) {
  // Windows can reserve the default emulator ports. Each AVD needs an adjacent pair.
  let port = 5650;
  while (port <= 5680 && (!(await available(port)) || !(await available(port + 1)))) port += 2;
  if (port > 5680) throw new Error('模拟器端口不可用，请通过 Device Manager 启动后重试。');
  console.log('正在启动模拟器', name);
  const args = [
    '-avd',
    name,
    '-port',
    String(port),
    '-no-snapshot',
    '-no-boot-anim',
    '-no-metrics',
  ];
  if (windows || software)
    args.push('-gpu', software ? 'swiftshader' : 'host', '-feature', '-Vulkan');
  const child = spawn(emulator, args, { detached: true, stdio: 'ignore', windowsHide: true });
  await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
  child.unref();
  return { serial: 'emulator-' + port, name };
}

function connection({ serial, name }) {
  const call = (...args) => read(adb, '-s', serial, ...args);
  const shell = (...args) => call('shell', ...args);
  const verify = () => {
    if (name && call('emu', 'avd', 'name').split(/\r?\n/)[0].trim() !== name) {
      throw new Error('模拟器已切换，请重新运行。');
    }
    const user = shell('am', 'get-current-user');
    if (!/^\d+$/.test(user)) throw new Error('无法确认 Android 当前用户。');
    return { user, abi: shell('getprop', 'ro.product.cpu.abi') };
  };
  return { call, shell, verify };
}

async function waitForBoot(shell) {
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    try {
      if (shell('getprop', 'sys.boot_completed') === '1') return;
    } catch {
      // ADB reports the transport as missing or offline during the first part of boot.
    }
    await delay(1500);
  }
  throw new Error('Android 未能在五分钟内完成启动，请检查模拟器。');
}

export function variantFor(abi) {
  if (abi === 'x86_64') return 'x86_64';
  if (abi === 'arm64-v8a') return 'arm64';
  throw new Error('不支持该设备架构 ' + abi);
}

function build(arch) {
  const task = ':app:assemble' + arch[0].toUpperCase() + arch.slice(1) + 'Debug';
  const env = { MAKEFLAGS: '-j4', CARGO_BUILD_JOBS: '3', ...process.env };
  // The standalone Gradle task builds Vite and embeds the generated assets in Rust.
  // An inherited Tauri CLI variable would instead connect to a separate dev server.
  delete env.TAURI_ANDROID_PROJECT_PATH;
  const args = [task, '--max-workers=3', '--console=plain', '--no-daemon'];
  const run = windows ? ['cmd.exe', '/d', '/c', 'gradlew.bat'] : ['sh', './gradlew'];
  execFileSync(run[0], [...run.slice(1), ...args], {
    cwd: project,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
}

export function apkName(metadata, arch) {
  const file = 'app-' + arch + '-debug.apk';
  if (
    metadata.applicationId !== app ||
    metadata.variantName !== arch + 'Debug' ||
    metadata.elements?.length !== 1 ||
    metadata.elements[0].outputFile !== file
  ) {
    throw new Error('构建产物与 Islune 的包名或目标架构不一致，已取消安装。');
  }
  return file;
}

async function artifact(arch) {
  const folder = join(project, 'app', 'build', 'outputs', 'apk', arch, 'debug');
  const metadata = JSON.parse(readFileSync(join(folder, 'output-metadata.json'), 'utf8'));
  const file = join(folder, apkName(metadata, arch));
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { file, sha: hash.digest('hex') };
}

function installed(shell, user) {
  if (
    !shell('pm', 'list', 'packages', '--user', user, app)
      .split(/\r?\n/)
      .includes('package:' + app)
  )
    return;
  const apk = shell('pm', 'path', '--user', user, app)
    .split(/\r?\n/)
    .find((s) => s.endsWith('/base.apk'))
    ?.slice('package:'.length);
  if (!/^\/data\/app\/[\w+./=~-]+\/base\.apk$/.test(apk))
    throw new Error('无法确认已安装的 Islune 路径。');
  const sha = shell('sha256sum', apk).split(/\s+/)[0];
  if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error('无法校验设备中的安装包。');
  return sha;
}

export function syncApk(device, target, apk, checkOnly) {
  const verify = () => {
    const current = device.verify();
    if (current.user !== target.user || current.abi !== target.abi)
      throw new Error('Android 用户或设备已改变。');
    return installed(device.shell, target.user);
  };
  if (verify() === apk.sha) return false;
  if (checkOnly)
    throw new Error('设备上的 Islune 与最近的调试构建不一致，请运行 pnpm dev:android。');
  console.log('正在安装当前构建，保留已有应用数据…');
  const output = device.call('install', '--user', target.user, '-r', apk.file);
  if (!/^Success$/m.test(output) || verify() !== apk.sha)
    throw new Error('安装校验失败，已停止启动。' + output);
  return true;
}

function isMainResumed(shell, user) {
  return shell('dumpsys', 'activity', 'activities', app)
    .split(/\r?\n/)
    .some((line) => {
      if (!/^\s*(?:topResumedActivity|mResumedActivity|ResumedActivity)\s*[:=]/.test(line))
        return false;
      return (
        line.includes(` u${user} ${app}/.MainActivity `) ||
        line.includes(` u${user} ${app}/${app}.MainActivity `)
      );
    });
}

function hasProcess(shell) {
  try {
    return !!shell('pidof', app);
  } catch (error) {
    if (error.status === 1 && !error.stderr?.trim()) return false;
    throw error;
  }
}

export async function launchApp(device, target, installedNow, wait = delay) {
  // System UI can restore the foreground activity shortly after a package update.
  // Opening a second activity during that restore can tear down the new Tauri runtime.
  if (installedNow) await wait(3000);
  for (let attempt = 0; attempt < 2; attempt++) {
    const { user, abi } = device.verify();
    if (user !== target.user || abi !== target.abi) throw new Error('Android 用户或设备已改变。');
    if (!isMainResumed(device.shell, user)) {
      const result = device.shell(
        'am',
        'start',
        '-W',
        '--user',
        user,
        '-a',
        'android.intent.action.MAIN',
        '-c',
        'android.intent.category.LAUNCHER',
        '-n',
        app + '/.MainActivity',
      );
      if (!/^Status: ok$/m.test(result)) throw new Error(result);
    }
    await wait(installedNow ? 3000 : 1000);
    if (isMainResumed(device.shell, user)) return;
    // Retry once only if the process exited during an update. Never steal focus
    // back when the app is still running and the user has switched away.
    if (!installedNow || hasProcess(device.shell)) break;
  }
  throw new Error('Islune 未停留在前台，请检查设备状态和应用启动日志。');
}

async function main() {
  const { values: args } = parseArgs({
    options: {
      avd: { type: 'string' },
      device: { type: 'string' },
      software: { type: 'boolean' },
      check: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (args.help) {
    console.log('pnpm dev:android [--avd 模拟器名 | --device 设备序列号] [--software] [--check]');
    return;
  }
  if (args.device && args.avd) throw new Error('请在 --device 与 --avd 中选择一个。');
  let device = selectDevice(devices(), args);
  if (!device) {
    if (args.check) throw new Error('没有找到已启动的目标模拟器。');
    const names = read(emulator, '-list-avds')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    device = await startAvd(selectAvd(names, args.avd), args.software);
  }
  const conn = connection(device);
  await waitForBoot(conn.shell);
  const target = conn.verify();
  const arch = variantFor(target.abi);
  console.log('Islune', device.name ?? '', device.serial, arch);
  if (!args.check) build(arch);
  const apk = await artifact(arch);
  const installedNow = syncApk(conn, target, apk, args.check);
  console.log('已核对', app, apk.sha.slice(0, 12));
  if (args.check) return;
  await launchApp(conn, target, installedNow);
  console.log('已启动 Islune');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
