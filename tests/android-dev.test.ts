import { describe, expect, it, vi } from 'vitest';
import {
  apkName,
  launchApp,
  selectAvd,
  selectDevice,
  syncApk,
  variantFor,
} from '../scripts/android.mjs';

const app = 'io.github.mozhit.islune.mobile';
const phone = { serial: 'phone', state: 'device' };
const avd = { serial: 'emulator-5650', state: 'device', name: 'Islune_Test' };
const other = { ...avd, serial: 'emulator-5554', name: 'Medium_Phone' };
const target = { user: '0', abi: 'x86_64' };
const apk = { file: 'app-x86_64-debug.apk', sha: 'a'.repeat(64) };
const previous = 'b'.repeat(64);

describe('Android development device', () => {
  it('uses an open emulator first and requires an explicit serial for hardware', () => {
    expect(selectDevice([phone, other], {})).toEqual(other);
    expect(selectDevice([phone], {})).toBeUndefined();
    expect(selectDevice([phone, avd], { device: 'phone' })).toEqual(phone);
    expect(() =>
      selectDevice([{ ...phone, state: 'unauthorized' }], { device: 'phone' }),
    ).toThrow();
  });

  it('does not silently choose between several running emulators', () => {
    expect(() => selectDevice([avd, other], {})).toThrow(/--avd/);
    expect(selectDevice([other, avd], { avd: avd.name })).toEqual(avd);
    expect(selectDevice([other], { avd: avd.name })).toBeUndefined();
    expect(selectDevice([other, avd], { device: avd.serial })).toEqual(avd);
  });

  it('starts a known virtual device without creating new profiles', () => {
    expect(selectAvd([other.name, avd.name])).toBe(avd.name);
    expect(selectAvd([other.name, avd.name], other.name)).toBe(other.name);
    expect(selectAvd([other.name])).toBe(other.name);
    expect(() => selectAvd([avd.name], 'unknown')).toThrow();
    expect(() => selectAvd(['One', 'Two'])).toThrow();
    expect(() => selectAvd([])).toThrow(/Device Manager/);
  });

  it('accepts only the standard app variant built for the selected ABI', () => {
    const metadata = {
      applicationId: app,
      variantName: 'x86_64Debug',
      elements: [{ outputFile: apk.file }],
    };
    expect(apkName(metadata, variantFor('x86_64'))).toBe(apk.file);
    expect(variantFor('arm64-v8a')).toBe('arm64');
    expect(() => variantFor('x86')).toThrow();
    expect(() => apkName({ ...metadata, applicationId: app + '.other' }, 'x86_64')).toThrow();
    expect(() => apkName(metadata, 'arm64')).toThrow();
    expect(() =>
      apkName({ ...metadata, elements: [{ outputFile: '../other.apk' }] }, 'x86_64'),
    ).toThrow();
  });
});

function device(initial: string | undefined, after = apk.sha) {
  let sha = initial;
  const path = '/data/app/~~A+F=/' + app + '-xyz==/base.apk';
  return {
    verify: vi.fn(() => target),
    shell: vi.fn((...args: string[]) => {
      const cmd = args.join(' ');
      if (cmd === 'pm list packages --user 0 ' + app)
        return ['package:' + app + '.other', ...(sha ? ['package:' + app] : [])].join('\r\n');
      if (cmd === 'pm path --user 0 ' + app) return 'package:' + path;
      if (cmd === 'sha256sum ' + path) return sha + '  ' + path;
      throw new Error(cmd);
    }),
    call: vi.fn((...args: string[]) => {
      expect(args).toEqual(['install', '--user', '0', '-r', apk.file]);
      sha = after;
      return 'Performing Streamed Install\r\nSuccess';
    }),
  };
}

describe('Android development build installation', () => {
  it('replaces stale APKs by digest even if the version did not change, and verifies the update', () => {
    const d = device(previous);
    expect(syncApk(d, target, apk, false)).toBe(true);
    expect(d.verify).toHaveBeenCalledTimes(2);
    expect(syncApk(d, target, apk, false)).toBe(false);
    expect(d.call).toHaveBeenCalledTimes(1);
  });

  it('ignores other packages with the same prefix when installing for the first time', () => {
    const d = device(undefined);
    expect(syncApk(d, target, apk, false)).toBe(true);
    expect(d.call).toHaveBeenCalledTimes(1);
  });

  it('checks without writing and refuses to proceed after a failed replacement', () => {
    const d = device(previous);
    expect(() => syncApk(d, target, apk, true)).toThrow(/dev:android/);
    expect(d.call).not.toHaveBeenCalled();
    expect(syncApk(device(apk.sha), target, apk, true)).toBe(false);
    expect(() => syncApk(device(previous, previous), target, apk, false)).toThrow(/校验/);
  });

  it('does not install when the active profile or ABI changed during compilation', () => {
    const d = device(previous);
    expect(() => syncApk(d, { ...target, user: '10' }, apk, false)).toThrow();
    expect(() => syncApk(d, { ...target, abi: 'arm64-v8a' }, apk, false)).toThrow();
    expect(d.call).not.toHaveBeenCalled();
  });
});

describe('Android application launch', () => {
  const resumed = `topResumedActivity=ActivityRecord{abcd u0 ${app}/.MainActivity t52}`;
  const wait = async () => {};

  function activity(states: string[], running = false) {
    const start = vi.fn(() => 'Status: ok\nComplete');
    return {
      start,
      verify: vi.fn(() => target),
      shell: (...args: string[]) => {
        const cmd = args.join(' ');
        if (cmd === 'dumpsys activity activities ' + app) return states.shift() ?? '';
        if (cmd === 'pidof ' + app) {
          if (running) return '1390';
          throw Object.assign(new Error('no process'), { status: 1, stderr: '' });
        }
        if (cmd.startsWith('am start -W --user 0 ')) {
          expect(args.at(-1)).toBe(app + '/.MainActivity');
          return start();
        }
        throw new Error(cmd);
      },
    };
  }

  it('reuses the activity restored by Android when the foreground APK is replaced', async () => {
    const d = activity([resumed, resumed]);
    await launchApp(d, target, true, wait);
    expect(d.start).not.toHaveBeenCalled();
  });

  it('retries after a successful start followed by an update-time process exit', async () => {
    const d = activity(['', '', '', resumed]);
    await launchApp(d, target, true, wait);
    expect(d.start).toHaveBeenCalledTimes(2);
    expect(d.verify).toHaveBeenCalledTimes(2);
  });

  it('does not match a different profile, package, or inactive task', async () => {
    for (const other of [
      resumed.replace('u0 ', 'u10 '),
      resumed.replace(app, app + '.other'),
      resumed.replace('topResumedActivity', 'lastPausedActivity'),
    ]) {
      const d = activity([other, resumed.replace('topResumedActivity=', 'ResumedActivity: ')]);
      await launchApp(d, target, false, wait);
      expect(d.start).toHaveBeenCalledOnce();
    }
  });

  it('reports a failed launch without taking focus from a running app or retrying forever', async () => {
    const switched = activity(['', ''], true);
    await expect(launchApp(switched, target, true, wait)).rejects.toThrow(/前台/);
    expect(switched.start).toHaveBeenCalledOnce();
    const failed = activity([]);
    await expect(launchApp(failed, target, true, wait)).rejects.toThrow(/前台/);
    expect(failed.start).toHaveBeenCalledTimes(2);
    const cold = activity([]);
    await expect(launchApp(cold, target, false, wait)).rejects.toThrow(/前台/);
    expect(cold.start).toHaveBeenCalledOnce();
  });
});
