import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { completeOnboarding, invoke } from './helpers.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const executable = resolve(process.env.ISLUNE_E2E_BINARY ?? join(root, 'target/debug/islune.exe'));
const execFileAsync = promisify(execFile);
const evidenceDirectory = join(root, 'test-results/native');
const evidence = {
  scope:
    'Real Windows main HWND, physical client/outer rectangles, primary monitor work area and isolated debug state. This host is not a multi-monitor validation.',
  observations: [],
};

// Resolve exactly the runner's executable before selecting an HWND. A similarly
// titled personal/release instance or WebView subprocess must never be moved.
const windowProbe = String.raw`
$ErrorActionPreference='Stop'
$taskApps=@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:ISLUNE_E2E_PROCESS_PATH })
if ($taskApps.Count -ne 1) { throw 'Expected exactly one process for the isolated E2E executable' }
$taskApp=$taskApps[0]
if ($env:ISLUNE_E2E_EXPECT_PID -and [int]$taskApp.ProcessId -ne [int]$env:ISLUNE_E2E_EXPECT_PID) { throw 'The isolated process changed before its window operation' }
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class IsluneWindowPlacementProbe {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MonitorInfo { public int size; public Rect monitor, work; public uint flags; }
  public delegate bool WindowCallback(IntPtr hwnd, IntPtr parameter);
  public delegate bool MonitorCallback(IntPtr monitor, IntPtr dc, IntPtr rectangle, IntPtr parameter);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern IntPtr GetThreadDpiAwarenessContext();
  [DllImport("user32.dll")] public static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool EnumWindows(WindowCallback callback, IntPtr parameter);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint command);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rectangle);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool GetClientRect(IntPtr hwnd, out Rect rectangle);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] public static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorCallback callback, IntPtr parameter);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)] public static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
  public static IntPtr MainWindow(uint processId, string expectedTitle) {
    var matches = new List<IntPtr>();
    EnumWindows(delegate(IntPtr hwnd, IntPtr parameter) {
      uint owner;
      GetWindowThreadProcessId(hwnd, out owner);
      if (owner == processId && IsWindowVisible(hwnd) && GetWindow(hwnd, 4) == IntPtr.Zero) {
        var title = new StringBuilder(512);
        GetWindowText(hwnd, title, title.Capacity);
        if (title.ToString() == expectedTitle) matches.Add(hwnd);
      }
      return true;
    }, IntPtr.Zero);
    if (matches.Count != 1) throw new InvalidOperationException("Expected exactly one visible main HWND in the isolated process");
    return matches[0];
  }
  public static MonitorInfo[] Monitors() {
    var monitors = new List<MonitorInfo>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr monitor, IntPtr dc, IntPtr rectangle, IntPtr parameter) {
      var info = new MonitorInfo();
      info.size = Marshal.SizeOf(typeof(MonitorInfo));
      if (!GetMonitorInfo(monitor, ref info)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      monitors.Add(info);
      return true;
    }, IntPtr.Zero);
    return monitors.ToArray();
  }
}
'@
[void][IsluneWindowPlacementProbe]::SetThreadDpiAwarenessContext([IntPtr](-4))
$taskHwnd=[IsluneWindowPlacementProbe]::MainWindow([uint32]$taskApp.ProcessId, $env:ISLUNE_E2E_MAIN_TITLE)
if ($env:ISLUNE_E2E_WINDOW_ACTION -eq 'place') {
  [void][IsluneWindowPlacementProbe]::ShowWindow($taskHwnd, 9)
  $taskPlacement=$env:ISLUNE_E2E_WINDOW_PLACEMENT | ConvertFrom-Json
  if (![IsluneWindowPlacementProbe]::SetWindowPos($taskHwnd,[IntPtr]::Zero,[int]$taskPlacement.x,[int]$taskPlacement.y,[int]$taskPlacement.width,[int]$taskPlacement.height,0x14)) { throw 'SetWindowPos failed for the isolated HWND' }
}
if ($env:ISLUNE_E2E_WINDOW_ACTION -eq 'maximize') { [void][IsluneWindowPlacementProbe]::ShowWindow($taskHwnd, 3) }
$taskRect=New-Object IsluneWindowPlacementProbe+Rect
$taskClient=New-Object IsluneWindowPlacementProbe+Rect
if (![IsluneWindowPlacementProbe]::GetWindowRect($taskHwnd,[ref]$taskRect)) { throw 'GetWindowRect failed' }
if (![IsluneWindowPlacementProbe]::GetClientRect($taskHwnd,[ref]$taskClient)) { throw 'GetClientRect failed' }
$taskMonitors=@([IsluneWindowPlacementProbe]::Monitors())
$taskPrimary=@($taskMonitors | Where-Object { $_.flags -band 1 })
if ($taskPrimary.Count -ne 1) { throw 'Expected exactly one primary monitor' }
function Convert-TaskRect($rect) { [pscustomobject]@{left=$rect.left;top=$rect.top;right=$rect.right;bottom=$rect.bottom;width=($rect.right-$rect.left);height=($rect.bottom-$rect.top)} }
[pscustomobject]@{
  pid=[int]$taskApp.ProcessId
  executable=$taskApp.ExecutablePath
  hwnd=$taskHwnd.ToInt64().ToString()
  outer=(Convert-TaskRect $taskRect)
  client=(Convert-TaskRect $taskClient)
  primaryWork=(Convert-TaskRect $taskPrimary[0].work)
  primaryMonitor=(Convert-TaskRect $taskPrimary[0].monitor)
  monitorCount=$taskMonitors.Count
  dpi=[IsluneWindowPlacementProbe]::GetDpiForWindow($taskHwnd)
  dpiAwareness=[IsluneWindowPlacementProbe]::GetAwarenessFromDpiAwarenessContext([IsluneWindowPlacementProbe]::GetThreadDpiAwarenessContext())
  maximized=[IsluneWindowPlacementProbe]::IsZoomed($taskHwnd)
} | ConvertTo-Json -Depth 5 -Compress
`;

async function inspectWindow(action = 'read', placement, expectedPid) {
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', windowProbe],
    {
      windowsHide: true,
      timeout: 20000,
      env: {
        ...process.env,
        ISLUNE_E2E_PROCESS_PATH: executable,
        ISLUNE_E2E_MAIN_TITLE: 'Islune - 星序',
        ISLUNE_E2E_WINDOW_ACTION: action,
        ISLUNE_E2E_WINDOW_PLACEMENT: JSON.stringify(placement ?? {}),
        ISLUNE_E2E_EXPECT_PID: expectedPid ? String(expectedPid) : '',
      },
    },
  );
  const result = JSON.parse(stdout.trim());
  assert.equal(result.dpiAwareness, 2, 'Win32 geometry must use physical per-monitor-aware pixels');
  assert.equal(resolve(result.executable).toLowerCase(), executable.toLowerCase());
  return result;
}

function assertCentered(sample) {
  const work = sample.primaryWork;
  const expected = {
    left: work.left + Math.floor(Math.max(0, work.width - sample.outer.width) / 2),
    top: work.top + Math.floor(Math.max(0, work.height - sample.outer.height) / 2),
  };
  assert.ok(
    Math.abs(sample.outer.left - expected.left) <= 2 &&
      Math.abs(sample.outer.top - expected.top) <= 2,
    `Main HWND must be centered in the primary physical work area: ${JSON.stringify({ sample, expected })}`,
  );
  return expected;
}

async function isolatedInformation() {
  const info = await invoke('data_info');
  const directory = await realpath(info.dataDirectory);
  const configured = process.env.ISLUNE_DATA_DIR;
  assert.ok(
    configured && isAbsolute(configured),
    'The runner must supply an absolute data directory',
  );
  assert.equal(directory, await realpath(configured));
  const databasePath = await realpath(info.databasePath);
  const databaseDirectory = await realpath(join(directory, 'user_data'));
  assert.equal(dirname(databasePath), databaseDirectory);
  assert.equal(
    databasePath,
    await realpath(join(directory, 'user_data', 'workspace.db')),
    'Core must use the actual database below this isolated root, never a personal database',
  );
  const subpath = relative(join(root, '.test-runtime'), directory);
  assert.ok(
    !isAbsolute(subpath) && !subpath.startsWith(`..${sep}`) && /^native-[^\\/]+$/.test(subpath),
    'Window placement must exercise only the runner-created native data directory',
  );
  // Core stores SQLite below user_data/, while window-state belongs directly to the
  // debug override root; these paths intentionally have different parents.
  return { ...info, directory, statePath: join(directory, '.window-state.json') };
}

async function persistEvidence(name, sample, details = {}) {
  evidence.observations.push({ name, observedAt: new Date().toISOString(), sample, ...details });
  await mkdir(evidenceDirectory, { recursive: true });
  await writeFile(
    join(evidenceDirectory, 'window-placement-real.json'),
    JSON.stringify(evidence, null, 2),
  );
  await browser.saveScreenshot(join(evidenceDirectory, 'window-placement-real.png'));
}

async function exitAndReload(info, before, expectedState) {
  // The production plugin flushes its cache on RunEvent::Exit. Ask the existing
  // normal exit command to do that before the driver replaces its session.
  await browser.execute(() => {
    setTimeout(() => {
      void window.__TAURI_INTERNALS__.invoke('application_exit').catch(() => {});
    }, 150);
  });
  let document;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const value = JSON.parse(await readFile(info.statePath, 'utf8'));
      if (value.main && expectedState(value.main)) {
        document = value;
        break;
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(
    document,
    'Normal exit must persist the current state inside the isolated data directory',
  );
  await browser.reloadSession();
  await completeOnboarding();
  const reloadedInfo = await isolatedInformation();
  assert.equal(reloadedInfo.statePath, info.statePath);
  assert.equal(reloadedInfo.databasePath, info.databasePath);
  const after = await inspectWindow();
  assert.notEqual(after.pid, before.pid, 'Reload must start a new native application process');
  return { after, statePath: info.statePath, saved: document.main };
}

(process.platform === 'win32' ? describe : describe.skip)(
  'real Windows startup placement and isolated window state',
  () => {
    it('starts on the primary work area and restores a resized window centered after process restart', async () => {
      // Deliberately no setWindowRect: the first observed rectangle is the
      // application's own startup placement, untouched by the WebDriver.
      await completeOnboarding();
      const info = await isolatedInformation();
      const initial = await inspectWindow();
      assert.equal(initial.maximized, false, 'The fresh isolated session starts in normal state');
      const expectedInitial = assertCentered(initial);
      await persistEvidence('startup', initial, {
        dataDirectory: info.directory,
        statePath: info.statePath,
        expected: expectedInitial,
      });

      const frameWidth = initial.outer.width - initial.client.width;
      const frameHeight = initial.outer.height - initial.client.height;
      const scale = initial.dpi / 96;
      const width = Math.min(initial.primaryWork.width - 96, Math.round(1000 * scale) + frameWidth);
      const height = Math.min(
        initial.primaryWork.height - 96,
        Math.round(680 * scale) + frameHeight,
      );
      assert.ok(
        width >= Math.ceil(780 * scale) + frameWidth,
        'A minimum-sized window must fit this host',
      );
      assert.ok(
        height >= Math.ceil(600 * scale) + frameHeight,
        'A minimum-sized window must fit this host',
      );
      const target = {
        x: initial.primaryWork.left + 12,
        y: initial.primaryWork.top + 16,
        width,
        height,
      };
      const moved = await inspectWindow('place', target, initial.pid);
      assert.equal(moved.maximized, false);
      assert.ok(Math.abs(moved.outer.width - width) <= 2);
      assert.ok(Math.abs(moved.outer.height - height) <= 2);
      assert.ok(Math.abs(moved.outer.left - target.x) <= 2);
      assert.ok(Math.abs(moved.outer.top - target.y) <= 2);
      const centerX = moved.primaryWork.left + (moved.primaryWork.width - moved.outer.width) / 2;
      assert.ok(
        Math.abs(moved.outer.left - centerX) > 30,
        'The prior position must be visibly off center',
      );
      await persistEvidence('resized-and-moved', moved, { target });

      const restarted = await exitAndReload(
        info,
        moved,
        (state) =>
          state.width === moved.client.width &&
          state.height === moved.client.height &&
          state.maximized === false,
      );
      assert.equal(restarted.saved.width, moved.client.width);
      assert.equal(restarted.saved.height, moved.client.height);
      assert.equal(restarted.after.maximized, false);
      assert.ok(Math.abs(restarted.after.client.width - moved.client.width) <= 2);
      assert.ok(Math.abs(restarted.after.client.height - moved.client.height) <= 2);
      const expected = assertCentered(restarted.after);
      assert.ok(Math.abs(restarted.after.outer.left - moved.outer.left) > 30);
      await persistEvidence('resized-restarted-centered', restarted.after, {
        ...restarted,
        expected,
      });
    });

    it('retains maximization after a real restart while its normal restore size remains intact', async () => {
      await completeOnboarding();
      const info = await isolatedInformation();
      const normal = await inspectWindow();
      assert.equal(normal.maximized, false);
      assertCentered(normal);
      const maximized = await inspectWindow('maximize', undefined, normal.pid);
      assert.equal(maximized.maximized, true);
      const restarted = await exitAndReload(
        info,
        maximized,
        (state) =>
          state.maximized === true &&
          state.width === normal.client.width &&
          state.height === normal.client.height,
      );
      assert.equal(
        restarted.after.maximized,
        true,
        'Startup must reapply the saved maximized state',
      );
      const work = restarted.after.primaryWork;
      assert.ok(restarted.after.outer.left <= work.left + 2);
      assert.ok(restarted.after.outer.top <= work.top + 2);
      assert.ok(restarted.after.outer.right >= work.right - 2);
      assert.ok(restarted.after.outer.bottom >= work.bottom - 2);
      await persistEvidence('maximized-restarted', restarted.after, restarted);

      // Keep later native specs in normal state; only this isolated HWND is changed.
      const restored = await inspectWindow(
        'place',
        {
          x: normal.outer.left,
          y: normal.outer.top,
          width: normal.outer.width,
          height: normal.outer.height,
        },
        restarted.after.pid,
      );
      assert.equal(restored.maximized, false);
      assert.ok(Math.abs(restored.client.width - normal.client.width) <= 2);
      assert.ok(Math.abs(restored.client.height - normal.client.height) <= 2);
      assertCentered(restored);
    });
  },
);
