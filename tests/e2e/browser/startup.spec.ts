import { expect, test, type Page } from '@playwright/test';

type BundledPluginError = { code: string; message: string };

declare global {
  interface Window {
    startupTest: {
      calls: string[];
      introFinished: boolean;
      finishServices: (bundledPluginError?: BundledPluginError) => void;
      finishDashboard: () => void;
      finishWidget: () => void;
    };
  }
}

async function mockStartup(page: Page, locked = false, startupAnimation?: 'particles') {
  await page.addInitScript(
    ({ locked, startupAnimation }) => {
      const state = {
        calls: [] as string[],
        introFinished: false,
        finishServices: (_bundledPluginError?: BundledPluginError) => {},
        finishDashboard: () => {},
        finishWidget: () => {},
      };
      let callback = 0;
      Object.assign(window, {
        startupTest: state,
        isTauri: true,
        __ISLUNE_STARTUP__: true,
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
          transformCallback: () => ++callback,
          async invoke(command: string, args: { key?: string; handler?: number } = {}) {
            state.calls.push(command);
            switch (command) {
              case 'startup_load': {
                const title = document.querySelector<HTMLElement>('.startup-name');
                state.introFinished =
                  title != null &&
                  getComputedStyle(title).opacity === '1' &&
                  document.querySelector('.startup-feedback svg') !== null;
                return new Promise<BundledPluginError | null>((resolve) => {
                  state.finishServices = (error) => resolve(error ?? null);
                });
              }
              case 'dashboard_load':
                await new Promise<void>((resolve) => {
                  state.finishDashboard = resolve;
                });
                return {};
              case 'database_request':
                await new Promise<void>((resolve) => {
                  state.finishWidget = resolve;
                });
                return [{ id: 'sample', title: '首屏笔记' }];
              case 'plugin:event|listen':
                return args.handler;
              case 'privacy_password_status':
                return { enabled: locked, locked, retrySeconds: 0 };
              case 'setting_get':
                return args.key === 'ui.preferences'
                  ? { theme: 'light', startupAnimation }
                  : args.key === 'onboarding.completed'
                    ? true
                    : null;
              case 'plugin_list':
                if (sessionStorage.getItem('slow-widget'))
                  return [
                    {
                      id: 'official.notes',
                      name: '笔记',
                      enabled: true,
                      version: '1',
                      manifest: {
                        entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
                        contributes: { pages: [{ id: 'notes' }] },
                      },
                    },
                  ];
                return [];
              case 'plugin_contributions':
                return {
                  widgets: [
                    {
                      pluginId: 'official.notes',
                      id: 'recent-notes',
                      name: '最近笔记',
                      defaultSize: { w: 3, h: 2 },
                    },
                  ],
                };
              default:
                return null;
            }
          },
        },
      });
    },
    { locked, startupAnimation },
  );
}

test('a bundled plugin signature failure shows a warning after the workspace opens', async ({
  page,
}) => {
  await mockStartup(page);
  await page.goto('/');
  const reason = '官方发布签名校验失败';
  await expect.poll(() => page.evaluate(() => window.startupTest.introFinished)).toBe(true);
  await page.evaluate(
    (message) =>
      window.startupTest.finishServices({
        code: 'CATALOG_PLUGIN_SIGNATURE',
        message,
      }),
    reason,
  );
  await expect
    .poll(() => page.evaluate(() => window.startupTest.calls.includes('dashboard_load')))
    .toBe(true);
  await page.evaluate(() => window.startupTest.finishDashboard());
  await expect(page.locator('.app')).toBeVisible();
  await expect(page.locator('.startup-splash')).toHaveCount(0);
  await expect(
    page.getByText('无法验证插件包的签名，请检查安装包来源', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(reason, { exact: true })).toBeVisible();
});

test('the main window can show a signature warning without the startup animation', async ({
  page,
}) => {
  await mockStartup(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('islune.startup.complete', 'true');
    Object.assign(window, { __ISLUNE_STARTUP_READY__: true });
  });
  await page.goto('/');
  await expect
    .poll(() => page.evaluate(() => window.startupTest.calls.includes('startup_load')))
    .toBe(true);
  await page.evaluate(() =>
    window.startupTest.finishServices({
      code: 'CATALOG_PLUGIN_SIGNATURE',
      message: '官方发布签名校验失败',
    }),
  );
  await expect(
    page.getByText('无法验证插件包的签名，请检查安装包来源', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('.startup-splash')).toHaveCount(0);
});

test('startup starts services after the brand entrance and reveals the rendered workspace', async ({
  page,
}) => {
  await mockStartup(page);
  await page.goto('/');
  const splash = page.locator('.startup-splash');
  await expect(splash).toHaveAttribute('data-phase', 'loading');
  await expect(splash).toHaveAttribute('data-animation', 'vivid');
  await expect(splash.locator('.startup-feedback svg')).toBeVisible();
  await expect(splash.locator('.startup-ambient feGaussianBlur').first()).toHaveAttribute(
    'stdDeviation',
    '71',
  );
  await expect.poll(() => page.evaluate(() => window.startupTest.introFinished)).toBe(true);
  expect(await page.evaluate(() => window.startupTest.calls)).toEqual(['startup_load']);
  await expect(page.locator('.app')).toHaveCount(0);
  const brandBefore = await splash.evaluate((scene) => {
    const icon = scene.querySelector('.islune-star')!.getBoundingClientRect();
    const title = scene.querySelector('.startup-name')!.getBoundingClientRect();
    const region = scene.getBoundingClientRect();
    return {
      iconLeft: icon.left,
      offsetX: title.left - icon.left,
      offsetY: title.top - icon.top,
      centered: Math.abs((icon.left + title.right) / 2 - (region.left + region.width / 2)) < 1,
    };
  });
  expect(brandBefore.centered).toBe(true);

  await page.evaluate(() => window.startupTest.finishServices());
  await expect(splash).toHaveAttribute('data-phase', 'mounting');
  await expect
    .poll(() => page.evaluate(() => window.startupTest.calls.includes('dashboard_load')))
    .toBe(true);
  await expect(page.locator('.startup-workspace')).toHaveAttribute('inert', '');
  await page.evaluate(() => window.startupTest.finishDashboard());
  await expect(splash).toHaveAttribute('data-phase', 'finishing');
  await expect(splash).toHaveAttribute('data-phase', 'reveal');
  await expect(page.locator('.app')).toBeVisible();
  await expect(splash.locator('.startup-feedback')).toHaveCount(0);
  const handoff = await splash.evaluate((scene, initial) => {
    const lights = scene.querySelector<HTMLElement>('.startup-lights')!;
    const glows = Array.from(lights.querySelectorAll('span'));
    const last = glows.at(-1)!;
    const star = scene.querySelector('.islune-star')!;
    const background = scene.querySelector<HTMLElement>('.startup-background')!;
    const wipe = background.getAnimations()[0].effect!.getTiming();
    const lastFlight = last.getAnimations()[0].effect!;
    const animations = scene
      .getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getTiming().iterations === 1);
    const seek = (time: number) => {
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = time;
      }
    };
    seek(200);
    const region = scene.getBoundingClientRect();
    const mark = star.getBoundingClientRect();
    const title = scene.querySelector('.startup-name')!.getBoundingClientRect();
    const centered =
      Math.abs((mark.left + title.right) / 2 - (region.left + region.width / 2)) < 1 &&
      Math.abs(
        (Math.min(mark.top, title.top) + Math.max(mark.bottom, title.bottom)) / 2 -
          (region.top + region.height / 2),
      ) < 1 &&
      Math.abs(mark.left - initial.iconLeft) < 1 &&
      Math.abs(title.left - mark.left - initial.offsetX) < 1 &&
      Math.abs(title.top - mark.top - initial.offsetY) < 1;
    const startsBehindStar = glows.every(
      (glow) => Number(getComputedStyle(glow).zIndex) < Number(getComputedStyle(star).zIndex),
    );
    const positionAt = (time: number) => {
      seek(time);
      const bounds = last.getBoundingClientRect();
      return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    };
    const approaching = positionAt(wipe.delay - 40);
    const backgroundWasVisible = getComputedStyle(background).opacity === '1';
    const atLens = positionAt(wipe.delay);
    seek(wipe.delay + Number(wipe.duration));
    const view = scene.getBoundingClientRect();
    const lens = last.getBoundingClientRect();
    const core = Number(getComputedStyle(lights).getPropertyValue('--startup-glow-core-ratio'));
    const x = lens.x + lens.width / 2;
    const y = lens.y + lens.height / 2;
    const farthestCorner = Math.hypot(
      Math.max(x - view.left, view.right - x),
      Math.max(y - view.top, view.bottom - y),
    );
    const occludes =
      getComputedStyle(last.querySelector('[data-startup-matte]')!).opacity === '1' &&
      (lens.width / 2) * core >= farthestCorner;
    const backgroundSwitched = getComputedStyle(background).opacity === '0';
    const earlierGlowsExited = glows.slice(0, -1).every((glow) => {
      const bounds = glow.getBoundingClientRect();
      return (
        glow.getAnimations()[0].effect!.getComputedTiming().endTime < wipe.delay &&
        (bounds.left >= view.right - 1 || bounds.bottom <= view.top + 1)
      );
    });
    const passing = positionAt(wipe.delay + 40);
    seek(lastFlight.getComputedTiming().endTime - 60);
    const staysRevealed = Number(getComputedStyle(background).opacity) === 0;
    for (const animation of animations) animation.play();

    return {
      centered,
      occludes,
      switchesAtLastGlow: backgroundWasVisible && backgroundSwitched && earlierGlowsExited,
      startsBehindStar,
      staysRevealed,
      movesThroughLens:
        atLens.x > approaching.x + 4 &&
        atLens.y < approaching.y - 4 &&
        passing.x > atLens.x + 4 &&
        passing.y < atLens.y - 4,
    };
  }, brandBefore);
  expect(handoff).toEqual({
    centered: true,
    occludes: true,
    switchesAtLastGlow: true,
    startsBehindStar: true,
    staysRevealed: true,
    movesThroughLens: true,
  });
  await expect(splash).toHaveCount(0);
  await expect(page.locator('.startup-workspace')).not.toHaveAttribute('inert');
  expect(
    await page.evaluate(() =>
      window.startupTest.calls.filter((command) => command === 'startup_load'),
    ),
  ).toEqual(['startup_load']);
});

test('startup keeps the splash in place until the measured widgets have their data', async ({
  page,
}) => {
  await mockStartup(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32' });
    sessionStorage.setItem('slow-widget', 'true');
  });
  await page.route('http://islune-surface.official.notes.plugins.localhost/**', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<body>正在读取<script>
  addEventListener('message',({data})=>{if(data.type==='islune-plugin-response')document.body.textContent=data.value[0].title});
  parent.postMessage({type:'islune-plugin-ready'},'*');
  parent.postMessage({type:'islune-plugin-request',command:'database_request',args:{operation:'select',payload:{table:'documents'}},id:'read'},'*');
  </script></body>`,
    }),
  );

  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.startupTest.introFinished)).toBe(true);
  await page.evaluate(() => window.startupTest.finishServices());
  await expect
    .poll(() => page.evaluate(() => window.startupTest.calls.includes('dashboard_load')))
    .toBe(true);
  await page.evaluate(() => window.startupTest.finishDashboard());
  const widget = page.frameLocator('[data-id="recent-notes"] iframe').locator('body');
  await expect(widget).toContainText('正在读取');
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(page.locator('.startup-splash')).toHaveAttribute('data-phase', 'mounting');
  await page.evaluate(() => window.startupTest.finishWidget());
  await expect(widget).toContainText('首屏笔记');
  await expect(page.locator('.startup-splash')).toHaveAttribute('data-phase', 'reveal');
});

test('particle startup waits for the first page and draws the transition before releasing it', async ({
  page,
}) => {
  await mockStartup(page, false, 'particles');
  await page.goto('/');
  const splash = page.locator('.startup-splash');
  const canvas = splash.locator('.startup-particles');
  await expect(splash).toHaveAttribute('data-phase', 'loading');
  await page.evaluate(() => window.startupTest.finishServices());
  await expect(splash).toHaveAttribute('data-phase', 'mounting');
  await expect(splash).toHaveAttribute('data-animation', 'particles');
  await expect
    .poll(() => page.evaluate(() => window.startupTest.calls.includes('dashboard_load')))
    .toBe(true);
  await expect(canvas).toHaveCount(0);
  await expect(splash.locator('.startup-feedback svg')).toBeVisible();

  await page.evaluate(() => window.startupTest.finishDashboard());
  await expect(splash).toHaveAttribute('data-phase', 'finishing');
  await expect(canvas).toBeVisible();
  await expect(splash.locator('.startup-feedback')).toHaveCount(0);
  await expect(page.locator('.startup-workspace')).toHaveAttribute('inert', '');
  const particlesOutsideBrand = await canvas.evaluate(
    (layer: HTMLCanvasElement) =>
      new Promise<boolean>((resolve) => {
        const brand = document.querySelector('.startup-brand')!.getBoundingClientRect();
        const context = layer.getContext('2d')!;
        const extent = Math.min(layer.width, Math.floor(brand.left / 2));
        function check() {
          if (!layer.isConnected) {
            resolve(false);
            return;
          }
          const pixels = context.getImageData(0, 0, extent, layer.height).data;
          if (pixels.some((alpha, i) => i % 4 === 3 && alpha > 45)) resolve(true);
          else requestAnimationFrame(check);
        }
        requestAnimationFrame(check);
      }),
  );
  expect(particlesOutsideBrand).toBe(true);
  await expect(splash).toHaveCount(0);
  await expect(page.locator('.startup-workspace')).not.toHaveAttribute('inert');
  await expect(page.getByRole('heading', { name: '主页' })).toBeVisible();
});

test('startup reveals the privacy lock screen and leaves workspace services gated', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockStartup(page, true, 'particles');
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.startupTest.introFinished)).toBe(true);
  await page.evaluate(() => window.startupTest.finishServices());
  await expect(page.locator('.startup-splash')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '输入隐私密码以进入软件' })).toBeVisible();
  await expect(page.getByLabel('隐私密码', { exact: true })).toBeFocused();
  expect(await page.evaluate(() => window.startupTest.calls)).not.toContain('dashboard_load');
});
