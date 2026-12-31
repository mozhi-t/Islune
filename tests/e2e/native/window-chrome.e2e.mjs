import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { completeOnboarding, invoke, navigate } from './helpers.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const execFileAsync = promisify(execFile);
const executable = resolve(process.env.ISLUNE_E2E_BINARY ?? join(root, 'target/debug/islune.exe'));
const directory = join(root, 'test-results/native');
const observations = [];
const probe = `
$ErrorActionPreference='Stop'
$taskMatches=@(Get-CimInstance Win32_Process -Filter "Name='islune.exe'" | Where-Object { $_.ExecutablePath -eq $env:ISLUNE_CHROME_EXE -and $_.CommandLine -notmatch '--type=' })
if ($taskMatches.Count -ne 1) { throw 'Expected exactly one isolated test process' }
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class IsluneChromeProbe {
 public delegate bool Callback(IntPtr window,IntPtr data);
 [StructLayout(LayoutKind.Sequential)] public struct Rect {public int left,top,right,bottom;}
 [StructLayout(LayoutKind.Sequential)] public struct Point {public int x,y;}
 [StructLayout(LayoutKind.Sequential)] public struct Monitor {public int size;public Rect rectangle,work;public int flags;}
 [StructLayout(LayoutKind.Sequential)] public struct Attribute {public int attribute;public IntPtr data;public UIntPtr size;}
 [DllImport("user32.dll")] public static extern bool EnumWindows(Callback callback,IntPtr data);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window,out uint process);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr window,StringBuilder text,int size);
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window,out Rect rect);
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window,out Rect rect);
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
 [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window,int command);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window,ref Point point);
 [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
 [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr window,uint flags);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern bool GetMonitorInfo(IntPtr window,ref Monitor monitor);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")] public static extern bool GetWindowCompositionAttribute(IntPtr window,ref Attribute value);
 [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window,int attribute,out int value,int size);
 public static IntPtr Find(uint process) {
  IntPtr found=IntPtr.Zero;
  EnumWindows(delegate(IntPtr window,IntPtr data) {uint owner;GetWindowThreadProcessId(window,out owner);var title=new StringBuilder(128);GetWindowText(window,title,128);if(owner==process && title.ToString()=="Islune")found=window;return true;},IntPtr.Zero);
  if(found==IntPtr.Zero)throw new Exception("Main test HWND missing");return found;
 }
 public static int Accent(IntPtr window) {
  var ptr=Marshal.AllocHGlobal(16);
  try {var value=new Attribute {attribute=19,data=ptr,size=(UIntPtr)16};return GetWindowCompositionAttribute(window,ref value)?Marshal.ReadInt32(ptr):-1;}finally{Marshal.FreeHGlobal(ptr);}
 }
}
'@
[void][IsluneChromeProbe]::SetThreadDpiAwarenessContext([IntPtr](-4))
$taskWindow=[IsluneChromeProbe]::Find([uint32]$taskMatches[0].ProcessId)
if($env:ISLUNE_CHROME_ACTION -eq 'restore') {[void][IsluneChromeProbe]::ShowWindow($taskWindow,9);[void][IsluneChromeProbe]::SetForegroundWindow($taskWindow)}
if($env:ISLUNE_CHROME_ACTION -eq 'drag' -or $env:ISLUNE_CHROME_ACTION -eq 'resize') {
 $taskPoint=New-Object IsluneChromeProbe+Point
 $taskPoint.x=220;$taskPoint.y=18
 [void][IsluneChromeProbe]::ClientToScreen($taskWindow,[ref]$taskPoint)
 if($env:ISLUNE_CHROME_ACTION -eq 'resize') {
  $taskOuter=New-Object IsluneChromeProbe+Rect
  [void][IsluneChromeProbe]::GetWindowRect($taskWindow,[ref]$taskOuter)
  $taskPoint.x=$taskOuter.right-2;$taskPoint.y=[int](($taskOuter.top+$taskOuter.bottom)/2)
 }
 [void][IsluneChromeProbe]::SetForegroundWindow($taskWindow)
 if ([IsluneChromeProbe]::GetForegroundWindow() -ne $taskWindow) { throw 'The test window must be in the foreground' }
 $originalCursor=New-Object IsluneChromeProbe+Point
 if (![IsluneChromeProbe]::GetCursorPos([ref]$originalCursor)) { throw 'Could not save the cursor position' }
 if (![IsluneChromeProbe]::SetCursorPos($taskPoint.x,$taskPoint.y)) { throw 'Could not start the test drag' }
 [IsluneChromeProbe]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
 try { for($taskStep=1;$taskStep -le 8;$taskStep++) {Start-Sleep -Milliseconds 30;$taskVertical=if($env:ISLUNE_CHROME_ACTION -eq 'drag'){6*$taskStep}else{0};[void][IsluneChromeProbe]::SetCursorPos(($taskPoint.x+8*$taskStep),($taskPoint.y+$taskVertical))} }
 finally {
  [IsluneChromeProbe]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
  [void][IsluneChromeProbe]::SetCursorPos($originalCursor.x,$originalCursor.y)
 }
}
$taskRect=New-Object IsluneChromeProbe+Rect
[void][IsluneChromeProbe]::GetWindowRect($taskWindow,[ref]$taskRect)
$taskMonitor=New-Object IsluneChromeProbe+Monitor
$taskMonitor.size=[Runtime.InteropServices.Marshal]::SizeOf($taskMonitor)
[void][IsluneChromeProbe]::GetMonitorInfo([IsluneChromeProbe]::MonitorFromWindow($taskWindow,2),[ref]$taskMonitor)
$taskBackdrop=0
$taskDwmStatus=[IsluneChromeProbe]::DwmGetWindowAttribute($taskWindow,38,[ref]$taskBackdrop,4)
if($env:ISLUNE_CHROME_ACTION -eq 'capture') {
 $taskClient=New-Object IsluneChromeProbe+Rect
 [void][IsluneChromeProbe]::GetClientRect($taskWindow,[ref]$taskClient)
 $taskOrigin=New-Object IsluneChromeProbe+Point
 [void][IsluneChromeProbe]::ClientToScreen($taskWindow,[ref]$taskOrigin)
 $taskBitmap=New-Object Drawing.Bitmap($taskClient.right,$taskClient.bottom)
 $taskGraphics=[Drawing.Graphics]::FromImage($taskBitmap)
 try {$taskGraphics.CopyFromScreen($taskOrigin.x,$taskOrigin.y,0,0,$taskBitmap.Size);$taskBitmap.Save($env:ISLUNE_CHROME_SCREENSHOT,[Drawing.Imaging.ImageFormat]::Png)}finally{$taskGraphics.Dispose();$taskBitmap.Dispose()}
}
[pscustomobject]@{pid=$taskMatches[0].ProcessId;backdropType=$taskBackdrop;dwmStatus=$taskDwmStatus;accent=[IsluneChromeProbe]::Accent($taskWindow);visible=[IsluneChromeProbe]::IsWindowVisible($taskWindow);maximized=[IsluneChromeProbe]::IsZoomed($taskWindow);minimized=[IsluneChromeProbe]::IsIconic($taskWindow);x=$taskRect.left;y=$taskRect.top;width=($taskRect.right-$taskRect.left);height=($taskRect.bottom-$taskRect.top);workWidth=($taskMonitor.work.right-$taskMonitor.work.left);workHeight=($taskMonitor.work.bottom-$taskMonitor.work.top)} | ConvertTo-Json -Compress
`;

async function inspect(action = 'read', captureName = 'mica-shell-real.png') {
  const run = (shell) =>
    execFileAsync(shell, ['-NoProfile', '-NonInteractive', '-Command', probe], {
      windowsHide: true,
      timeout: 20000,
      env: {
        ...process.env,
        ISLUNE_CHROME_EXE: executable,
        ISLUNE_CHROME_ACTION: action,
        ISLUNE_CHROME_SCREENSHOT: join(directory, captureName),
      },
    });
  // Prefer in-process compilation. Windows PowerShell can fail to launch
  // csc.exe from a medium-integrity WebDriver session.
  const { stdout } = await run('pwsh.exe').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return run('powershell.exe');
  });
  const result = JSON.parse(stdout.trim());
  observations.push({ action, ...result });
  return result;
}

describe('the real wallpaper-based Windows window frame', () => {
  before(completeOnboarding);
  after(async () => {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'mica-shell-real.json'), JSON.stringify(observations, null, 2));
  });

  it('uses wallpaper-only Mica Alt, removes the system caption and drags through its custom title', async () => {
    assert.equal(await invoke('plugin:window|is_decorated'), false);
    await browser.waitUntil(
      async () => (await $('html').getAttribute('data-window-material')) === 'mica',
    );
    const before = await inspect();
    assert.ok(
      before.backdropType === 4,
      `The HWND must use wallpaper-only Mica Alt, not desktop acrylic: ${JSON.stringify(before)}`,
    );
    await inspect('drag');
    const after = await inspect();
    assert.ok(
      Math.abs(after.x - before.x) > 20 && Math.abs(after.y - before.y) > 20,
      'The custom caption must move the native HWND',
    );
    const resized = await inspect('resize');
    assert.ok(
      resized.width > after.width + 20,
      'The frameless window must retain native edge resizing',
    );
    await browser.execute(() => document.querySelector('.sidebar a[href="/plugins"]').click());
    await $('h1').waitForDisplayed();
    await mkdir(directory, { recursive: true });
    await inspect('capture');
  });

  it('drags the onboarding preview over the covered title bar and still accepts button clicks', async () => {
    await navigate('/settings');
    await $('button=关于').click();
    await $('button[aria-label="进入开发者选项"]').click();
    const mode = $('#setting-developer-mode input');
    await mode.waitForEnabled();
    const enabled = await mode.isSelected();
    if (!enabled) await $('#setting-developer-mode label').click();
    try {
      await $('button=预演引导').waitForClickable();
      await $('button=预演引导').click();
      await $('.setup-preview [data-step="welcome"]').waitForDisplayed();
      const before = await inspect();
      await inspect('drag');
      const after = await inspect();
      assert.ok(
        Math.abs(after.x - before.x) > 20 && Math.abs(after.y - before.y) > 20,
        'Dragging the welcome screen must move the native window',
      );
      assert.deepEqual([after.width, after.height], [before.width, before.height]);
      await $('.setup-next').click();
      await $('h1=选择语言').waitForDisplayed();
      await $('button=退出预演').click();
      await $('.setup-preview').waitForExist({ reverse: true });
    } finally {
      if (await $('.setup-exit').isExisting()) await $('.setup-exit').click();
      if (!enabled && (await mode.isSelected())) await $('#setting-developer-mode label').click();
    }
  });

  it('maximizes, restores and minimizes using the actual custom buttons', async () => {
    await $('.window-drag-region').doubleClick();
    await $('button[aria-label="还原窗口"]').waitForDisplayed();
    await $('.window-drag-region').doubleClick();
    await $('button[aria-label="最大化窗口"]').waitForDisplayed();
    await $('button[aria-label="最大化窗口"]').click();
    await $('button[aria-label="还原窗口"]').waitForDisplayed();
    const maximized = await inspect();
    assert.equal(maximized.maximized, true);
    assert.ok(maximized.width >= maximized.workWidth && maximized.height >= maximized.workHeight);
    await $('button[aria-label="还原窗口"]').click();
    await $('button[aria-label="最大化窗口"]').waitForDisplayed();
    assert.equal((await inspect()).maximized, false);
    await $('button[aria-label="最小化窗口"]').click();
    assert.equal((await inspect()).minimized, true);
    await inspect('restore');
    await $('button[aria-label="最小化窗口"]').waitForDisplayed();
  });

  it('uses the existing close-to-tray preference when its custom close button is clicked', async () => {
    await invoke('setting_set', { key: 'general.preferences', value: { closeToTray: true } });
    await $('button[aria-label="关闭窗口"]').click();
    assert.equal((await inspect()).visible, false);
    await inspect('restore');
    await $('button[aria-label="关闭窗口"]').waitForDisplayed();
    assert.ok((await invoke('data_info')).databasePath.includes('native-'));
  });

  it('pops its dependent tint setting, previews and persists tint, and restores material preferences across restart', async () => {
    const previous = await invoke('setting_get', { key: 'ui.preferences' });
    const toggle = () =>
      $(
        '//div[contains(@class,"setting-row")][.//strong[normalize-space(.)="启用 Windows 云母材质"]]//input',
      );
    const openAppearance = async () => {
      await navigate('/settings');
      await $('//nav[contains(@class,"settings-nav")]//button[normalize-space(.)="外观"]').click();
      await toggle().waitForEnabled();
    };
    const checkMenuReturn = async () => {
      await $('//nav[contains(@class,"settings-nav")]//button[normalize-space(.)="通用"]').click();
      const frames = await browser.execute(
        () =>
          new Promise((done) => {
            const frames = [];
            const start = performance.now();
            Array.from(document.querySelectorAll('.settings-nav button'))
              .find((button) => button.textContent === '外观')
              .click();
            const sample = () => {
              const shell = document.querySelector('.setting-children');
              if (shell) {
                const style = getComputedStyle(shell.firstElementChild);
                const guide = shell.querySelector('svg').getBoundingClientRect();
                frames.push({
                  phase: shell.dataset.revealPhase,
                  scale: new DOMMatrixReadOnly(style.transform).a,
                  blur: style.filter,
                  guideWidth: guide.width,
                  guideHeight: guide.height,
                });
              }
              if (performance.now() - start < 420) requestAnimationFrame(sample);
              else done(frames);
            };
            requestAnimationFrame(sample);
          }),
      );
      assert.ok(frames.length > 5);
      assert.ok(
        frames.every(
          (frame) => frame.phase === 'open' && frame.scale === 1 && frame.blur === 'blur(0px)',
        ),
        'Returning to appearance must not replay the popup',
      );
      assert.ok(frames.every((frame) => frame.guideWidth === 20 && frame.guideHeight === 24));
      observations.push({ action: 'appearance-menu-return', frames });
    };
    try {
      await openAppearance();
      assert.equal(await toggle().isSelected(), true);
      const children = () => $('.setting-children');
      const slider = () => $('input[aria-label="云母材质着色程度"]');
      await browser.waitUntil(
        async () => (await children().getAttribute('data-reveal-phase')) === 'open',
      );
      assert.equal(await toggle().getAttribute('aria-expanded'), 'true');
      assert.equal(await slider().getValue(), '56');
      await checkMenuReturn();
      const tint = () =>
        browser.execute(() => ({
          value: Number(document.querySelector('input[aria-label="云母材质着色程度"]').value),
          background: getComputedStyle(document.querySelector('.app')).backgroundColor,
          variable: Number(
            document.querySelector('.app').style.getPropertyValue('--windows-mica-tint'),
          ),
        }));
      const originalTint = await tint();
      const geometry = await browser.execute(() => {
        const input = document.querySelector('input[aria-label="云母材质着色程度"]');
        const range = input.getBoundingClientRect();
        const thumb = input.parentElement
          .querySelector('[class$="__thumb"]')
          .getBoundingClientRect();
        return {
          x: Math.round(thumb.x + thumb.width / 2),
          y: Math.round(thumb.y + thumb.height / 2),
          target: Math.round(range.x + 20 + 0.638 * (range.width - 40)),
        };
      });
      await browser.performActions([
        {
          type: 'pointer',
          id: 'mica-tint-pointer',
          parameters: { pointerType: 'mouse' },
          actions: [
            { type: 'pointerMove', duration: 0, origin: 'viewport', x: geometry.x, y: geometry.y },
            { type: 'pointerDown', button: 0 },
            {
              type: 'pointerMove',
              duration: 160,
              origin: 'viewport',
              x: geometry.target,
              y: geometry.y,
            },
          ],
        },
      ]);
      const preview = await tint();
      assert.ok(preview.value > 63 && preview.value < 65);
      assert.notEqual(
        preview.value,
        Math.round(preview.value),
        'Thumb movement must remain continuous',
      );
      assert.ok(Math.abs(preview.variable - preview.value / 100) < 0.00001);
      assert.notEqual(
        preview.background,
        originalTint.background,
        'Wallpaper tint must preview before release',
      );
      assert.equal(
        (await invoke('setting_get', { key: 'ui.preferences' }))?.windowsBackdropTint,
        undefined,
      );
      await browser.releaseActions();
      const savedTint = Math.round(preview.value);
      await browser.waitUntil(
        async () =>
          (await invoke('setting_get', { key: 'ui.preferences' }))?.windowsBackdropTint ===
          savedTint,
      );
      assert.equal(
        Number(await slider().getValue()),
        preview.value,
        'The integer save must not snap the continuous thumb',
      );
      assert.equal((await inspect()).backdropType, 4);
      observations.push({ action: 'tint-preview', originalTint, preview, savedTint });
      await toggle().click();
      assert.equal(await children().getProperty('inert'), true);
      await browser.waitUntil(
        async () => (await children().getAttribute('data-reveal-phase')) === 'closed',
      );
      assert.equal(await toggle().getAttribute('aria-expanded'), 'false');
      await browser.waitUntil(
        async () =>
          (await invoke('setting_get', { key: 'ui.preferences' }))?.windowsBackdrop === false,
      );
      await browser.waitUntil(
        async () => (await $('html').getAttribute('data-window-material')) === 'solid',
      );
      assert.ok((await inspect()).backdropType < 2);
      await browser.reloadSession();
      await completeOnboarding();
      await openAppearance();
      assert.equal(await toggle().isSelected(), false);
      assert.equal(await children().isDisplayed(), false);
      assert.equal(
        (await invoke('setting_get', { key: 'ui.preferences' }))?.windowsBackdropTint,
        savedTint,
      );
      assert.ok((await inspect()).backdropType < 2);
      await browser.execute(() => {
        window.__micaReveal = new Promise((resolve) => {
          document.querySelector('input[aria-controls]').addEventListener(
            'change',
            () => {
              const frames = [];
              const start = performance.now();
              let openedAt;
              const sample = () => {
                const now = performance.now();
                const phase = document.querySelector('.setting-children').dataset.revealPhase;
                if (phase === 'opening' && openedAt === undefined) openedAt = now;
                const style = getComputedStyle(document.querySelector('.setting-children-inner'));
                frames.push({
                  time: performance.now() - start,
                  scale: new DOMMatrixReadOnly(style.transform).a,
                  blur: style.filter,
                  phase,
                  rootClasses: document.documentElement.className,
                });
                if (openedAt === undefined ? now - start < 3000 : now - openedAt < 450)
                  requestAnimationFrame(sample);
                else resolve(frames);
              };
              requestAnimationFrame(sample);
            },
            { once: true },
          );
        });
      });
      await toggle().click();
      const reveal = await browser.execute(() => window.__micaReveal);
      observations.push({ action: 'user-mica-reveal', frames: reveal });
      const maximumScale = Math.max(...reveal.map((frame) => frame.scale));
      assert.ok(
        maximumScale > 1.007,
        `User activation must produce a visible elastic overshoot: peak=${maximumScale}, frames=${reveal.length}`,
      );
      await browser.waitUntil(
        async () => (await children().getAttribute('data-reveal-phase')) === 'open',
      );
      assert.equal(Number(await slider().getValue()), savedTint);
      assert.equal(
        await toggle().getAttribute('aria-controls'),
        await children().getAttribute('id'),
      );
      await browser.waitUntil(
        async () => (await $('html').getAttribute('data-window-material')) === 'mica',
      );
      assert.equal((await inspect()).backdropType, 4);
      await checkMenuReturn();
      const solid = $(
        '//div[contains(@class,"setting-row")][.//strong[normalize-space(.)="减少透明效果"]]//input',
      );
      await solid.click();
      await browser.waitUntil(
        async () => (await $('html').getAttribute('data-window-material')) === 'solid',
      );
      assert.ok((await inspect()).backdropType < 2);
      await solid.click();
      await browser.waitUntil(
        async () => (await $('html').getAttribute('data-window-material')) === 'mica',
      );
      assert.equal((await inspect()).backdropType, 4);
      await inspect('capture', 'mica-settings-real.png');
    } finally {
      await invoke('setting_set', { key: 'ui.preferences', value: previous ?? {} });
      await browser.refresh();
      await completeOnboarding();
    }
  });
});
