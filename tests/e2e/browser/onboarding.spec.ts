import { expect, test, type Page } from '@playwright/test';

const developer = '/settings?section=about&page=developer';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const next = (page: Page) => button(page, '下一步').click();
const localOnly = '暂不配置存储源，仅创建本地数据库';
type Scenario = {
  step?: 'add' | 'storage' | 'plugins' | 'complete';
  legacy?: boolean;
  fresh?: boolean;
  adopt?: boolean;
  failInstall?: boolean;
  failVerification?: boolean;
  offline?: boolean;
  widgetPlugin?: boolean;
  fullBoard?: boolean;
  removeHome?: boolean;
  unread?: boolean;
};

async function desktop(page: Page, scenario: Scenario = {}) {
  await page.setViewportSize({ width: 780, height: 600 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(
    ({
      step,
      legacy,
      fresh,
      adopt,
      failInstall,
      failVerification,
      offline,
      widgetPlugin,
      fullBoard,
      removeHome,
      unread,
    }: Scenario) => {
      const settings: Record<string, unknown> = {
        'onboarding.completed': legacy ? null : !step,
        'onboarding.step': step,
        'ui.preferences': { theme: 'light', removeHome },
        'general.preferences': { closeMode: 'ask' },
        'ui.developerMode': true,
        ...JSON.parse(sessionStorage.getItem('test-settings') ?? '{}'),
      };
      const calls: Array<{ command: string; args: unknown }> = [];
      const label =
        new URLSearchParams(location.search).get('window') === 'marketplace'
          ? 'marketplace'
          : fresh
            ? 'vault-locked'
            : 'main';
      const listeners: Array<() => void> = [];
      let closeWindow: (() => void) | undefined;
      let configured = !!adopt;
      let verified = false;
      const config = {
        storageSourceName: adopt ? '已配对设备' : '',
        bucket: '',
        endpoint: '',
        region: 'auto',
        pathStyle: false,
      };
      const status = () => ({
        configured,
        config: {
          ...config,
          storageSourceVerification: { state: verified ? 'healthy' : 'unverified' },
          storageSourceEnabled: verified,
        },
      });
      Object.assign(window, {
        isTauri: true,
        calls,
        ...(fresh ? { __ISLUNE_VAULT_LOCKED__: true } : {}),
        ...(adopt ? { __ISLUNE_STORAGE_ADOPTION__: true } : {}),
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label }, currentWebview: { label } },
          transformCallback: (handle: () => void) => listeners.push(handle),
          async invoke(
            command: string,
            args: {
              key?: string;
              id?: string;
              value?: unknown;
              handler?: number;
              event?: string;
              request?: { config?: object };
            } = {},
          ) {
            calls.push({ command, args });
            switch (command) {
              case 'vault_status':
                return { phase: 'locked', code: 'VAULT_NEW', message: '请创建或恢复数据库' };
              case 'privacy_password_status':
                return { enabled: false, locked: false };
              case 'plugin:event|listen':
                if (args.event === 'request-close-choice')
                  closeWindow = listeners[args.handler! - 1];
                return args.handler;
              case 'plugin:window|close':
                closeWindow?.();
                return null;
              case 'setting_get':
                return settings[args.key!] ?? null;
              case 'setting_set':
                settings[args.key!] = args.value;
                sessionStorage.setItem('test-settings', JSON.stringify(settings));
                return null;
              case 'plugin_market_catalog':
                return { allowThirdParty: false, catalog: [], thirdParty: [] };
              case 'plugin_list':
                return widgetPlugin
                  ? [
                      {
                        id: 'demo.agenda',
                        version: '1.0.0',
                        name: '日程',
                        enabled: true,
                        permissions: [],
                      },
                    ]
                  : [];
              case 'notification_list':
                return unread
                  ? [
                      {
                        id: 'practice-reminder',
                        title: '任务即将到期',
                        body: '整理本周的产品反馈',
                        source: 'Islune',
                        priority: 0,
                        type: 0,
                        createdAt: new Date().toISOString(),
                        read: false,
                      },
                    ]
                  : [];
              case 'backup_list':
              case 'sync_conflicts':
                return [];
              case 'plugin_contributions':
                return widgetPlugin
                  ? {
                      widgets: [
                        {
                          id: 'tasks',
                          name: '今日待办',
                          pluginId: 'demo.agenda',
                          defaultSize: { w: 3, h: 2 },
                          preview: { rows: ['整理资料', '准备会议'] },
                        },
                      ],
                    }
                  : {};
              case 'dashboard_load':
                return fullBoard
                  ? {
                      board: [
                        {
                          instanceId: 'existing',
                          pluginId: 'system',
                          widgetId: 'clock',
                          settings: {},
                          x: 0,
                          y: 0,
                          w: 10,
                          h: 6,
                        },
                      ],
                    }
                  : {};
              case 'search_all':
                return { results: [], failures: [] };
              case 'sync_status':
                return status();
              case 'sync_configure':
                Object.assign(config, args.request?.config);
                configured = true;
                return status();
              case 'storage_adoption_status':
                return { id: 'adoption', phase: 'ready', paired: true };
              case 'storage_verify':
                if (failVerification) {
                  failVerification = false;
                  throw { message: '存储源暂时不可用' };
                }
                verified = true;
                return { state: adopt ? 'synced' : 'ready' };
              case 'onboarding_catalog':
                return {
                  remote: adopt ? ['official.notes', 'official.task-list', 'example.external'] : [],
                  offers: offline
                    ? null
                    : [
                        { id: 'official.notes', name: '笔记', sha256: 'notes-digest' },
                        { id: 'official.task-list', name: '任务清单', sha256: 'tasks-digest' },
                        { id: 'official.fragments', name: '碎片笔记', sha256: 'fragments-digest' },
                      ],
                  error: offline ? '网络不可用' : null,
                };
              case 'onboarding_inspect_plugin':
                return {
                  manifest:
                    args.id === 'official.notes'
                      ? {
                          id: args.id,
                          name: '笔记',
                          permissions: ['storage.own', 'notifications.send'],
                        }
                      : { id: args.id, name: '任务清单', permissions: [] },
                };
              case 'onboarding_install_plugin':
                if (failInstall && args.id === 'official.task-list') {
                  failInstall = false;
                  throw { message: '下载中断' };
                }
                return null;
              default:
                return null;
            }
          },
        },
      });
    },
    scenario,
  );
}

function calls(page: Page, command: string) {
  return page.evaluate((command) => {
    const log: Array<{ command: string; args: unknown }> = Reflect.get(window, 'calls');
    return log.filter((item) => item.command === command).map((item) => item.args);
  }, command);
}

test('greeting, language placeholder and preferences reach only explicit local creation', async ({
  page,
}) => {
  await desktop(page, { fresh: true });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '你好' })).toBeVisible();
  const progress = page.getByRole('progressbar', { name: '初始化进度' });
  await expect(progress).toHaveAttribute('aria-valuenow', '1');
  await next(page);
  await expect(page.getByRole('tab', { name: '简体中文' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('tab', { name: /English/ })).toBeDisabled();
  await next(page);
  await page.getByRole('tab', { name: '深色' }).click();
  const reduceMotion = page.getByRole('switch', { name: '减少动态效果' });
  await reduceMotion.press('Space');
  await expect(reduceMotion).toBeChecked();
  await next(page);
  await page.getByRole('tab', { name: '隐藏到托盘' }).click();
  await next(page);
  await expect(progress.locator('[data-state="done"]')).toHaveCount(4);
  await expect(progress.locator('[data-state="current"]')).toHaveCount(1);
  await expect(progress.locator('[data-state="pending"]')).toHaveCount(2);
  await page.getByRole('button', { name: /从原设备快速配置/ }).click();
  await expect(page.getByRole('dialog').getByRole('listitem')).toHaveCount(4);
  await button(page, '取消').click();
  expect(await calls(page, 'vault_initialize')).toEqual([]);
  await button(page, localOnly).click();
  expect(await calls(page, 'vault_initialize')).toEqual([
    { firstRun: { theme: 'dark', closeMode: 'tray', reduceMotion: true }, addSource: false },
  ]);
  expect(await calls(page, 'sync_status')).toEqual([]);
});

test('the greeting changes from top to bottom in both directions and respects reduced motion', async ({
  page,
}) => {
  await desktop(page, { fresh: true });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  const welcome = page.getByRole('main', { name: '首次设置' });
  await expect(welcome.getByRole('heading', { name: '你好' })).toBeVisible();
  const order = await welcome.evaluate((root) => {
    const read = (selector: string) => {
      const style = getComputedStyle(root.querySelector(selector)!);
      return {
        fontSize: parseFloat(style.fontSize),
        delay: parseFloat(style.animationDelay),
        duration: parseFloat(style.animationDuration),
        name: style.animationName.split(',')[0],
      };
    };
    return [read('h1'), read('.setup-copy > p'), read('footer')];
  });
  const [greeting, message, action] = order;
  expect(greeting.fontSize).toBe(48);
  expect(message.fontSize).toBe(30);
  expect(greeting.duration).toBeGreaterThan(0);
  expect(message.delay).toBeGreaterThanOrEqual(greeting.delay + greeting.duration);
  expect(action.delay).toBeGreaterThanOrEqual(message.delay + message.duration);
  expect(order.every(({ name }) => name === 'setup-focus')).toBe(true);

  const lines = welcome.locator('.setup-copy [lang]');
  await expect(lines).toHaveText(['你好', 'Hello', '欢迎使用 Islune', 'Welcome to Islune']);
  // Seek every translation on one clock. Offsetting each by its own delay
  // would hide regressions where the lines overlap or change in reverse order.
  const cycle = await lines.evaluateAll((items) => {
    const players = items.map((item) => item.getAnimations()[0]);
    for (const player of players) player.pause();
    const [title, , subtitle] = players.map((player) => player.effect!.getComputedTiming());
    const duration = Number(title.duration);
    const delay = title.delay ?? 0;
    const stagger = (subtitle.delay ?? 0) - delay;
    const sample = (ms: number) =>
      items.map((item, index) => {
        players[index].currentTime = ms;
        const style = getComputedStyle(item);
        const opacity = Number(style.opacity);
        if (opacity > 0.1 && opacity < 0.9 && style.filter.includes('blur(')) return 'blur';
        return opacity;
      });
    // The blend should be visible for at least 400ms, not just at the midpoint.
    const transition = (center: number) => [-200, 0, 200].map((offset) => sample(center + offset));
    const passes = [0, 1].map((turn) => {
      const center = delay + (turn + 0.5) * duration;
      return {
        upper: transition(center),
        lower: transition(center + stagger),
        settled: sample(center + (duration + stagger) / 2),
      };
    });
    return { duration, stagger, passes };
  });
  expect(cycle.duration).toBe(3000);
  expect(cycle.stagger).toBe(1000);
  for (const [index, { upper, lower, settled }] of cycle.passes.entries()) {
    const from = index === 0 ? [1, 0] : [0, 1];
    const to = index === 0 ? [0, 1] : [1, 0];
    for (const frame of upper) expect(frame).toEqual(['blur', 'blur', ...from]);
    for (const frame of lower) expect(frame).toEqual([...to, 'blur', 'blur']);
    expect(settled).toEqual([...to, ...to]);
  }
  await expect(welcome.getByRole('heading')).toHaveAccessibleName('你好');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(welcome.locator('footer')).toHaveCSS('animation-name', 'none');
  await expect(lines.first()).toHaveCSS('animation-name', 'none');
  expect(
    await lines.evaluateAll((items) => items.map((item) => getComputedStyle(item).opacity)),
  ).toEqual(['1', '0', '1', '0']);
  await next(page);
  await expect(page.locator('.setup-bubble').first()).toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await next(page);
  await page.getByRole('switch', { name: '减少动态效果' }).press('Space');
  await button(page, '上一步').click();
  await button(page, '上一步').click();
  await expect(lines.first()).toHaveCSS('animation-name', 'none');
  await expect(lines.first()).toHaveCSS('opacity', '1');
  await expect(lines.last()).toHaveCSS('opacity', '0');
  await expect(welcome.locator('footer')).toBeVisible();
});

test('users can immediately add a source from a fresh installation', async ({ page }) => {
  await desktop(page, { fresh: true });
  await page.goto('/');
  for (let i = 0; i < 4; i++) await next(page);
  await button(page, '添加存储源').click();
  expect(await calls(page, 'vault_initialize')).toEqual([
    { firstRun: { theme: 'system', closeMode: 'ask', reduceMotion: false }, addSource: true },
  ]);
});

test('saving credentials alone never marks storage as verified and installation retries only the failed plugin', async ({
  page,
}) => {
  await desktop(page, { step: 'add', failVerification: true, failInstall: true });
  await page.goto('/');
  const editor = page.getByRole('dialog', { name: '添加存储源' });
  await editor.getByRole('button', { name: '存储源' }).click();
  await page.getByRole('option', { name: '缤纷云 S4' }).click();
  await editor.getByRole('textbox', { name: '存储桶（Bucket）' }).fill('demo-bucket');
  await editor.getByRole('textbox', { name: 'Access Key' }).fill('demo-access');
  await editor.getByLabel('Secret Key').locator('input').fill('demo-secret');
  await button(page, '保存并验证配置').click();
  await expect(page.getByText('存储源暂时不可用')).toBeVisible();
  await expect(page.locator('.setup-verified')).toHaveCount(0);
  await expect(page.locator('.setup-next')).toBeDisabled();
  await button(page, '重试').click();
  await button(page, '完成').click();
  await expect(page.locator('.setup-verified')).toContainText('已完成');
  await expect(page.locator('.setup-verified')).toContainText('缤纷云 S4');
  await next(page);
  const list = page.getByRole('group', { name: '可选官方插件' });
  await list.getByText('笔记', { exact: true }).click();
  await list.getByText('任务清单').click();
  await next(page);
  const review = page.getByRole('dialog', { name: '确认安装笔记' });
  await expect(review.getByRole('checkbox', { name: '保存自身数据' })).toBeChecked();
  await expect(review.getByRole('checkbox', { name: '发送通知' })).toBeChecked();
  await review.getByText('发送通知', { exact: true }).click();
  await expect(review.getByRole('checkbox', { name: '发送通知' })).not.toBeChecked();
  await button(page, '确认安装').click();
  await expect(page.getByRole('alert')).toContainText('下载中断');
  await expect(list.getByRole('checkbox', { name: '笔记', exact: true })).toBeDisabled();
  await button(page, '重试安装').click();
  await expect(button(page, '进入 Islune')).toBeVisible();
  expect(await calls(page, 'onboarding_install_plugin')).toEqual([
    { id: 'official.notes', sha256: 'notes-digest', permissions: ['storage.own'] },
    { id: 'official.task-list', sha256: 'tasks-digest', permissions: [] },
    { id: 'official.task-list', sha256: 'tasks-digest', permissions: [] },
  ]);
});

async function spotlight(page: Page, title: string) {
  const tour = page.getByRole('dialog', { name: '新手教程' });
  await expect(tour.getByRole('heading')).toHaveText(title);
  await expect(tour.locator('.tour-panel')).toBeInViewport({ ratio: 1 });
  await expect(tour.locator('.tour-frame')).toBeInViewport({ ratio: 1 });
  await expect(tour).toHaveAttribute('data-missing', 'false');
}

async function expectCentered(page: Page) {
  await expect
    .poll(() =>
      page.locator('.tour-panel').evaluate((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return Math.max(
          Math.abs(x + (width - innerWidth) / 2),
          Math.abs(y + (height - innerHeight) / 2),
        );
      }),
    )
    .toBeLessThan(1);
}

async function panelGuide(page: Page, title: string, target: string) {
  const hint = page.getByRole('region', { name: '新手教程' });
  await expect(hint.getByRole('heading')).toHaveText(title);
  await expect(button(page, '跳过')).toHaveCount(1);
  await expect(hint).toBeInViewport({ ratio: 1 });
  const frame = page.locator('.tour-panel-frame');
  await expect(frame).toBeVisible();
  await expect
    .poll(() =>
      frame.evaluate((node, selector) => {
        const box = node.getBoundingClientRect();
        const item = node
          .closest('.dialog-content')!
          .querySelector(selector)!
          .getBoundingClientRect();
        if (box.top < 0 || box.left < 0 || box.bottom > innerHeight || box.right > innerWidth)
          return Infinity;
        return Math.max(
          Math.abs(box.top - item.top),
          Math.abs(box.left - item.left),
          Math.abs(box.bottom - item.bottom),
          Math.abs(box.right - item.right),
        );
      }, target),
    )
    .toBeLessThan(6);
}

async function openComponentLibrary(page: Page) {
  await next(page);
  await spotlight(page, '试着编辑主页');
  await expect(button(page, '下一步')).toHaveCount(0);
  await button(page, '编辑主页').click();
  await spotlight(page, '认识编辑工具');
  await expect(page.locator('.dashboard-grid')).toHaveClass(/editing/);
  await next(page);
  await spotlight(page, '添加一个小组件');
  await button(page, '添加组件').click();
  await expect(page.getByRole('dialog', { name: '添加小组件' })).toBeVisible();
  await panelGuide(page, '选择组件来源', '.picker-head');
}

async function previewTour(page: Page, scenario: Scenario = {}) {
  await desktop(page, { legacy: true, ...scenario });
  await page.goto(developer);
  await button(page, '预演教程').click();
  await spotlight(page, '从主页开始');
  await expect(page).toHaveURL(developer);
  await page.locator('[data-nav-key="/"]').click();
  await expect(page).toHaveURL(/\/$/);
}

// Freeze real browser transitions, so even slow CI workers can inspect the same point in time.
async function pauseTourMove(page: Page, activate: () => Promise<void>, scope = '.tour-overlay') {
  const layer = page.locator(scope);
  const moving = '[data-tour-box], .tour-panel, .tour-panel-frame';
  const captured = await layer.evaluateHandle((node, selector) => {
    let stopped = false;
    // WebKit can deliver transitionrun after the whole transition has elapsed
    // on a high-DPI software renderer. Read the transitions at the style change.
    const observer = new MutationObserver(() => {
      const parts = Array.from(node.querySelectorAll(selector));
      const transitions = parts.map((part) =>
        part.getAnimations().filter((motion) => motion instanceof CSSTransition),
      );
      // Reversing starts with the previous transitions paused.
      if (transitions.some((group) => !group.some((motion) => motion.playState === 'running')))
        return;
      observer.disconnect();
      const moves = transitions.flat();
      const ends = moves.map((motion) => Number(motion.effect!.getComputedTiming().endTime));
      const halfway = Math.max(...ends) / 2;
      for (const motion of moves) {
        motion.pause();
        motion.currentTime = halfway;
      }
      stopped = true;
    });
    observer.observe(node, { subtree: true, attributeFilter: ['style', 'data-travel'] });
    return () => stopped;
  }, moving);
  await activate();
  await expect.poll(() => captured.evaluate((ready) => ready())).toBe(true);
  await captured.dispose();
  const parts = layer.locator(moving);
  await expect
    .poll(() =>
      parts.evaluateAll((nodes) =>
        nodes.every((node) => node.getAnimations().some((motion) => motion.playState === 'paused')),
      ),
    )
    .toBe(true);
}

async function finishTourMove(page: Page, scope = '.tour-overlay') {
  await page.locator(scope).evaluate((node) => {
    for (const motion of node.getAnimations({ subtree: true })) {
      if (motion.playState === 'paused') motion.finish();
    }
  });
}

test('the frame and coach travel together, reverse in flight and respect both reduced motion settings', async ({
  page,
}) => {
  await previewTour(page);
  await page.setViewportSize({ width: 1160, height: 760 });
  await expect(button(page, '编辑主页')).toBeVisible();
  const frame = page.locator('.tour-frame');
  const panel = page.locator('.tour-panel');
  // The sidebar changes its inset at the wide breakpoint. Start at the
  // settled home icon, not the last position in the narrow viewport.
  const home = page.locator('[data-nav-key="/"]');
  await expect
    .poll(async () => (await frame.boundingBox())!.y + 5)
    .toBe((await home.boundingBox())!.y);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const origin = (await frame.boundingBox())!;
  const start = (await panel.boundingBox())!;
  const edit = (await button(page, '编辑主页').boundingBox())!;
  await pauseTourMove(page, () => next(page));
  const halfway = (await frame.boundingBox())!;
  const coach = (await panel.boundingBox())!;
  expect(halfway.x).toBeGreaterThan(origin.x);
  expect(halfway.x).toBeLessThan(edit.x - 5);
  expect(halfway.width).toBeGreaterThan(origin.width);
  expect(halfway.width).toBeLessThan(edit.width + 10);
  expect(halfway.height).toBeCloseTo(halfway.width, 1);
  const [opening, rim, outline] = await page.locator('[data-tour-box]').evaluateAll((nodes) =>
    nodes.map((node) => {
      const { x, y, width, height } = (node as SVGRectElement).getBBox();
      return { x, y, width, height };
    }),
  );
  expect(opening).toEqual(outline);
  expect(rim).toEqual(outline);
  expect(coach.x).toBeGreaterThan(start.x);
  expect(coach.y).toBeGreaterThan(start.y);
  expect(coach.y + coach.height).toBeLessThan(halfway.y);
  // Reverse the paused transition. It must start at the current geometry.
  await pauseTourMove(page, () => button(page, '上一步').click());
  const returning = (await frame.boundingBox())!;
  // A browser can shorten each axis independently when reversing a transition.
  const distance = (box: typeof origin) => Math.hypot(box.x - origin.x, box.y - origin.y);
  expect(distance(returning)).toBeGreaterThan(0);
  expect(distance(returning)).toBeLessThan(distance(halfway));
  // Use pixel bounds mid-flight. IntersectionObserver rounds fractional SVG
  // bounds and can report a ratio just under one for a fully visible frame.
  const viewport = page.viewportSize()!;
  for (const box of [returning, (await panel.boundingBox())!]) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => frame.boundingBox()).toEqual(origin);
  await expect.poll(() => panel.boundingBox()).toEqual(start);
  await spotlight(page, '从主页开始');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await pauseTourMove(page, () => next(page));
  await page.locator('html').evaluate((root) => root.classList.add('reduce-motion'));
  await expect.poll(async () => (await frame.boundingBox())!.x).toBeCloseTo(edit.x - 5, 0);
  expect(await panel.evaluate((node) => node.getAnimations().length)).toBe(0);
  await expect(button(page, '编辑主页')).toBeFocused();
  // Returning to the anchored pencil should shrink the frame even while
  // the individual tools are using their own closing spring.
  await page.locator('html').evaluate((root) => root.classList.remove('reduce-motion'));
  await button(page, '编辑主页').click();
  await expect(page.locator('[data-action-island]')).toHaveAttribute('data-action-phase', 'open');
  const toolbar = (await frame.boundingBox())!;
  await pauseTourMove(page, () => button(page, '上一步').click());
  const folding = (await frame.boundingBox())!;
  expect(folding.height).toBeLessThan(toolbar.height);
  expect(folding.height).toBeGreaterThan(edit.height + 10);
  await finishTourMove(page);
  await expect.poll(async () => (await frame.boundingBox())!.y).toBeCloseTo(edit.y - 5, 0);
});

test('paired devices restore matching plugins and the setup hands off to startup and the full tour once', async ({
  page,
}) => {
  test.slow();
  await desktop(page, { step: 'storage', adopt: true });
  await page.goto('/');
  await button(page, '完成').click();
  await expect(page.locator('.setup-verified')).toContainText('已完成');
  await next(page);
  await expect(page.getByRole('heading', { name: '恢复云端插件' })).toBeVisible();
  const list = page.getByRole('group', { name: '待恢复的官方插件' });
  await expect(list.getByRole('checkbox')).toHaveCount(2);
  await expect(list.getByRole('checkbox').first()).toBeChecked();
  await expect(list.getByRole('checkbox').first()).toBeDisabled();
  await expect(page.getByText(/example.external/)).toBeVisible();
  await button(page, '下载并安装').click();
  await button(page, '确认安装').click();
  await button(page, '进入 Islune').click();
  await expect(page.locator('.startup-splash')).toBeVisible();
  const tour = page.getByRole('dialog', { name: '新手教程' });
  await expect(tour).toContainText('从主页开始');
  await expect(button(page, '上一步')).toBeDisabled();
  await next(page);
  await button(page, '上一步').click();
  await expect(tour).toContainText('从主页开始');
  await openComponentLibrary(page);
  await next(page);
  await panelGuide(page, '把小组件放到主页上', '.dialog-body');
  await button(page, '数字时钟 4×2').click();
  const tile = page.locator('[data-tour="practice-widget"]');
  await spotlight(page, '试试右键菜单');
  await expect(tile).toHaveAttribute('data-id', 'clock');
  await tile.click({ button: 'right' });
  await spotlight(page, '换一个小组件');
  await page.getByRole('menuitem', { name: '替换小组件' }).click();
  await next(page);
  await panelGuide(page, '换一张卡片', '.dialog-body');
  await expect(button(page, '数字时钟 4×2')).toBeDisabled();
  await button(page, '日期牌 2×2').click();
  await spotlight(page, '移除这个小组件');
  await expect(tile).toHaveAttribute('data-id', 'date');
  await tile.click({ button: 'right' });
  await spotlight(page, '从菜单删除');
  await page.getByRole('menuitem', { name: '删除小组件' }).click();
  await spotlight(page, '收起编辑工具');
  await expect(tile).toHaveCount(0);
  await button(page, '收起主页操作').click();
  await spotlight(page, '在侧栏切换工具');
  await expect(page.locator('.dashboard-grid.editing')).toHaveCount(0);
  await next(page);

  await spotlight(page, '搜索记录和命令');
  await button(page, '搜索与命令').click();
  const input = page.getByRole('searchbox', { name: '搜索内容与命令' });
  await panelGuide(page, '试着搜索', '.command-header .search-field');
  await input.fill('设置');
  await panelGuide(page, '查看搜索结果', '.command-results');
  await input.press('Enter');
  await expect(page).toHaveURL(/\/$/);
  await input.press('Escape');
  await spotlight(page, '查看通知');
  await button(page, '通知中心').click();
  await panelGuide(page, '按状态筛选通知', '[role="tablist"]');
  await page.getByRole('tab', { name: '未读' }).click();
  await panelGuide(page, '查看未读通知', '.notice-panel');
  await expect(button(page, '全部标记为已读')).toBeDisabled();
  await next(page);
  await panelGuide(page, '返回主窗口', '.dialog-close');
  await expect(button(page, '关闭')).toBeFocused();
  await button(page, '上一步').click();
  await panelGuide(page, '查看未读通知', '.notice-panel');
  await expect(button(page, '下一步')).toBeFocused();
  await expect(page.getByRole('tab', { name: '未读' })).toHaveAttribute('aria-selected', 'true');
  await next(page);
  await button(page, '关闭').click();

  await spotlight(page, '打开设置');
  await expect(page).toHaveURL(/\/$/);
  await page.locator('.sidebar-bottom a[href="/settings"]').click();
  await spotlight(page, '快速找到设置项');
  await expect(page).toHaveURL('/settings');
  for (const [id, row] of [
    ['plugins', 'plugin-market'],
    ['sync', 'sync-clone'],
    ['privacy', 'export-recovery-key'],
    ['shortcuts', 'shortcut-search'],
  ]) {
    const previous = page.url();
    await next(page);
    const category = page.locator('[data-tour-section="' + id + '"]');
    await expect(category).toBeFocused();
    await expect(page).toHaveURL(previous);
    await expect(button(page, '下一步')).toHaveCount(0);
    await category.click();
    await expect(page).toHaveURL('/settings?section=' + id);
    const target = page.locator('#setting-' + row);
    await expect(target).toBeInViewport({ ratio: 1 });
    if (id === 'privacy') {
      await page.setViewportSize({ width: 1920, height: 1080 });
      await expect(target).toBeInViewport({ ratio: 1 });
      await page.setViewportSize({ width: 780, height: 600 });
      await expect(target).toBeInViewport({ ratio: 1 });
      // Sensitive controls are explanatory only.
      await target.locator('button').dispatchEvent('click');
      expect(await calls(page, 'recovery_export')).toEqual([]);
    }
    await expect(tour.locator('.tour-panel')).toBeInViewport({ ratio: 1 });
    await expect(tour.locator('.tour-frame')).toBeInViewport({ ratio: 1 });
  }
  await button(page, '上一步').click();
  await expect(page).toHaveURL('/settings?section=shortcuts');
  await page.locator('[data-tour-section="privacy"]').click();
  await next(page);
  await page.locator('[data-tour-section="shortcuts"]').click();
  await next(page);
  await spotlight(page, '回到主页');
  await expect(page).toHaveURL('/settings?section=shortcuts');
  await page.locator('[data-nav-key="/"]').click();
  await expect(tour.getByRole('heading')).toHaveText('现在可以开始了');
  await expect(tour.locator('.tour-frame, svg[aria-hidden] mask')).toHaveCount(0);
  await expect(tour).toHaveAttribute('data-missing', 'false');
  await expect(button(page, '完成')).toBeFocused();
  await expect(button(page, '跳过')).toHaveCount(0);
  await expectCentered(page);
  await button(page, '完成').click();
  for (const command of [
    'dashboard_save',
    'notification_read',
    'notification_delete',
    'plugin_market_open',
  ]) {
    expect(await calls(page, command)).toEqual([]);
  }
  await expect(tour).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  expect(await calls(page, 'onboarding_install_plugin')).toEqual([
    {
      id: 'official.notes',
      sha256: 'notes-digest',
      permissions: ['storage.own', 'notifications.send'],
    },
    { id: 'official.task-list', sha256: 'tasks-digest', permissions: [] },
  ]);
  await page.reload();
  await expect(page.locator('.app')).toBeVisible();
  await expect(page.locator('.setup,.tour-panel')).toHaveCount(0);
  expect(await calls(page, 'onboarding_catalog')).toEqual([]);
});

test('practice works on a full board with an installed plugin, drag deletion and undoing a lesson', async ({
  page,
}) => {
  await previewTour(page, { fullBoard: true, widgetPlugin: true });
  const original = page.locator('[data-instance="existing"]');
  await expect(original).toBeVisible();
  const before = await calls(page, 'setting_set');
  await openComponentLibrary(page);
  await expect(page.getByRole('tab', { name: '插件组件' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await next(page);
  await panelGuide(page, '把小组件放到主页上', '.widget-gallery .example');
  await button(page, '今日待办 3×2').click();
  const tile = page.locator('[data-tour="practice-widget"]');
  await spotlight(page, '试试右键菜单');
  await expect(tile).toBeInViewport({ ratio: 1 });
  await expect(tile).toContainText('整理资料');
  await expect(tile).toHaveAttribute('data-plugin', 'demo.agenda');
  await expect(tile).toBeFocused();
  await tile.press('Shift+F10');
  await spotlight(page, '换一个小组件');
  await page.keyboard.press('Escape');
  await spotlight(page, '试试右键菜单');
  await tile.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '替换小组件' }).click();
  await page.getByRole('tab', { name: '插件组件' }).click();
  await expect(button(page, '今日待办 3×2')).toBeDisabled();
  await expect(page.getByText(/选一张卡片继续练习/)).toBeVisible();
  await page.getByRole('tab', { name: '系统组件' }).click();
  await button(page, '极简时钟 2×2').click();
  await spotlight(page, '移除这个小组件');
  await expect(page.locator('.trash-haze')).toHaveAttribute('data-visible', 'false');
  const box = (await tile.boundingBox())!;
  const trash = (await page.locator('.trash-target').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(page.locator('.trash-haze')).toHaveAttribute('data-visible', 'true');
  await expect(page.locator('.trash-target')).toHaveText('拖到这里');
  await page.mouse.move(trash.x + trash.width / 2, trash.y + trash.height / 2, { steps: 12 });
  await expect(page.locator('.trash-haze')).toHaveAttribute('data-hot', 'true');
  await expect(page.locator('.trash-target')).toHaveText('松手删除');
  await expect(page.locator('.tour-panel')).toBeHidden();
  await page.mouse.up();
  await spotlight(page, '收起编辑工具');
  await expect(tile).toHaveCount(0);
  await button(page, '上一步').click();
  await expect(tile).toHaveAttribute('data-id', 'compact-clock');
  await button(page, '上一步').click();
  await expect(tile).toHaveAttribute('data-plugin', 'demo.agenda');
  await tile.click({ button: 'right' });
  await spotlight(page, '换一个小组件');
  await button(page, '跳过').click();
  await expect(page).toHaveURL(developer);
  await expect(page.locator('.tour-panel, .islune-menu-popover')).toHaveCount(0);
  expect(await calls(page, 'setting_set')).toEqual(before);
  await page.locator('[data-nav-key="/"]').click();
  await expect(page.locator('.widget')).toHaveCount(1);
  await expect(original).toBeVisible();
  await expect(button(page, '编辑主页')).toBeVisible();
  for (const command of ['plugin_procedure', 'plugin_uninstall', 'dashboard_save']) {
    expect(await calls(page, command)).toEqual([]);
  }
});

test('custom text can be edited in place and window prompts return focus to the lesson', async ({
  page,
}) => {
  await previewTour(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openComponentLibrary(page);
  await expect(page.getByRole('region', { name: '新手教程' })).toBeVisible();
  await pauseTourMove(page, () => button(page, '自定义文本 2×2').click());
  const movingPanel = (await page.locator('.tour-panel').boundingBox())!;
  const movingFrame = (await page.locator('.tour-frame').boundingBox())!;
  expect(movingPanel.y + movingPanel.height).toBeLessThan(movingFrame.y);
  await finishTourMove(page);
  await spotlight(page, '试试右键菜单');
  const tile = page.locator('[data-tour="practice-widget"]');
  const before = (await tile.boundingBox())!;
  await tile.press('ArrowRight');
  await expect.poll(async () => (await tile.boundingBox())!.x).toBeGreaterThan(before.x + 40);
  await expect
    .poll(async () => {
      const card = (await tile.boundingBox())!;
      const outline = (await page.locator('.tour-frame').boundingBox())!;
      return Math.abs(outline.x + 5 - card.x);
    })
    .toBeLessThan(1);
  await button(page, '关闭窗口').click();
  await expect(page.getByRole('dialog', { name: '关闭 Islune' })).toBeVisible();
  await page.keyboard.press('Escape');
  await spotlight(page, '试试右键菜单');
  await expect(tile).toBeFocused();
  await tile.click({ button: 'right' });
  await spotlight(page, '换成自己的文字');
  await page.getByRole('menuitem', { name: '修改文本' }).click();
  await panelGuide(page, '写下想显示的文字', '.dialog-body');
  await page.getByRole('textbox', { name: '显示文本' }).fill('今天读书半小时');
  await panelGuide(page, '预览修改效果', '[data-tour="apply-text"]');
  await button(page, '应用').click();
  await spotlight(page, '移除这个小组件');
  await expect(tile).toContainText('今天读书半小时');
  await tile.press('Delete');
  await spotlight(page, '收起编辑工具');
  await button(page, '跳过').click();
  await expect(page).toHaveURL(developer);
  expect(await calls(page, 'dashboard_save')).toEqual([]);
});

test('cancelling a picker or menu retries the action and a keyboard exit restores the preview', async ({
  page,
}) => {
  await previewTour(page);
  await openComponentLibrary(page);
  await page.getByRole('tab', { name: '插件组件' }).click();
  await panelGuide(page, '试试系统组件', '[role="tab"]:first-of-type');
  await expect(page.getByText(/选一张卡片继续练习/)).toBeVisible();
  await page.keyboard.press('Escape');
  await spotlight(page, '添加一个小组件');
  await button(page, '添加组件').click();
  await button(page, '日期牌 2×2').click();
  const tile = page.locator('[data-tour="practice-widget"]');
  await spotlight(page, '试试右键菜单');
  // The prompt sits above the practice widget, covering the clock's center.
  // Right-click its visible top edge to exercise the guard on a real widget.
  await page
    .locator('.widget[data-id="clock"]')
    .click({ button: 'right', position: { x: 40, y: 22 } });
  await expect(page.getByRole('menu')).toHaveCount(0);
  await tile.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '替换小组件' }).click();
  await button(page, '关闭').click();
  await spotlight(page, '试试右键菜单');
  await tile.click({ button: 'right' });
  await button(page, '上一步').click();
  await spotlight(page, '试试右键菜单');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(developer);
  await expect(page.locator('.tour-panel')).toHaveCount(0);
  await button(page, '预演教程').click();
  await spotlight(page, '从主页开始');
  await page.keyboard.press('Escape');
  expect(await calls(page, 'dashboard_save')).toEqual([]);
});

test('with home hidden, the tour starts with available controls and keeps the current route', async ({
  page,
}) => {
  await desktop(page, { removeHome: true });
  await page.goto(developer);
  await button(page, '预演教程').click();
  await spotlight(page, '搜索记录和命令');
  await expect(page).toHaveURL(developer);
  await expect(button(page, '上一步')).toBeDisabled();
  await button(page, '跳过').click();
  await expect(page).toHaveURL(developer);
});

async function previewWithoutHome(page: Page, scenario: Scenario = {}) {
  await desktop(page, { removeHome: true, ...scenario });
  await page.goto(developer);
  await button(page, '预演教程').click();
  await spotlight(page, '搜索记录和命令');
  await button(page, '搜索与命令').click();
  await page.getByRole('searchbox', { name: '搜索内容与命令' }).press('Escape');
  await spotlight(page, '查看通知');
  await button(page, '通知中心').click();
  await panelGuide(page, '按状态筛选通知', '[role="tablist"]');
}

test('a filter change moves the outline while the tips stay inside the dialog', async ({
  page,
}) => {
  await previewWithoutHome(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const frame = page.locator('.tour-panel-frame');
  const start = (await frame.boundingBox())!;
  const list = (await page.locator('.notice-panel').boundingBox())!;
  await pauseTourMove(
    page,
    () => page.getByRole('tab', { name: '未读' }).click(),
    '.notification-center',
  );
  const moving = (await frame.boundingBox())!;
  expect(moving.y).toBeGreaterThan(start.y);
  expect(moving.y).toBeLessThan(list.y);
  expect(moving.height).toBeGreaterThan(start.height);
  expect(moving.height).toBeLessThan(list.height);
  await expect(page.getByRole('region', { name: '新手教程' })).toBeInViewport({ ratio: 1 });
  await finishTourMove(page, '.notification-center');
  await panelGuide(page, '查看未读通知', '.notice-panel');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await next(page);
  await panelGuide(page, '返回主窗口', '.dialog-close');
  await button(page, '关闭').click();
  await spotlight(page, '快速找到设置项');
});

test('the market guides new and existing windows only while the user is touring', async ({
  page,
}) => {
  await previewWithoutHome(page);
  await button(page, '关闭').click();
  await spotlight(page, '快速找到设置项');
  await next(page);
  await page.locator('[data-tour-section="plugins"]').click();
  await button(page, '浏览').click();
  const market = await page.context().newPage();
  await desktop(market);
  await market.goto('/?window=marketplace');
  await spotlight(market, '选择插件来源');
  await next(market);
  await spotlight(market, '获取官方插件');
  await button(market, '获取官方目录').dispatchEvent('click');
  expect(await calls(market, 'plugin_catalog_browse')).toEqual([]);
  await button(market, '上一步').click();
  await market.getByRole('tab', { name: '本地插件包' }).click();
  await spotlight(market, '导入本地插件包');
  await expect(market.locator('.tour-panel')).toContainText('已关闭本地安装');
  await next(market);
  await spotlight(market, '快速找到插件');
  await market.getByRole('searchbox', { name: '搜索插件' }).fill('相册');
  await button(market, '完成').click();
  await expect(market.locator('.tour-panel')).toHaveCount(0);
  await expect(market.getByRole('searchbox', { name: '搜索插件' })).toHaveValue('相册');
  await spotlight(page, '添加更多工具');
  await button(page, '浏览').click();
  await spotlight(market, '选择插件来源');
  await button(page, '跳过').click();
  await expect(page).toHaveURL(developer);
  await expect(market.locator('.tour-panel')).toHaveCount(0);
  await market.reload();
  await expect(market.getByRole('heading', { name: '插件市场' })).toBeVisible();
  await expect(market.locator('.tour-panel')).toHaveCount(0);
  await market.close();
});

test('a hidden home still gets a centered finish card and can step back and resize', async ({
  page,
}) => {
  await previewWithoutHome(page);
  await page.keyboard.press('Escape');
  await spotlight(page, '快速找到设置项');
  for (const id of ['plugins', 'sync', 'privacy', 'shortcuts']) {
    await next(page);
    await page.locator('[data-tour-section="' + id + '"]').click();
  }
  await spotlight(page, '用熟悉的快捷键');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await pauseTourMove(page, () => next(page));
  await expect(page.locator('.tour-panel')).toContainText('现在可以开始了');
  await expect(page.locator('.tour-frame')).toHaveCount(0);
  await finishTourMove(page);
  await expectCentered(page);
  await page.setViewportSize({ width: 1360, height: 860 });
  await expectCentered(page);
  await button(page, '上一步').click();
  await spotlight(page, '用熟悉的快捷键');
  await next(page);
  await expectCentered(page);
  await expect(page).toHaveURL('/settings?section=shortcuts');
  await button(page, '完成').click();
  await expect(page).toHaveURL(developer);
  await expect(page.locator('.tour-overlay')).toHaveCount(0);
});

test('skipping from a nested guide exits the preview without mutating messages or the board', async ({
  page,
}) => {
  await previewWithoutHome(page, { unread: true });
  await expect(page.locator('.notification-center')).toContainText('任务即将到期');
  await expect(button(page, '清空')).toBeDisabled();
  await expect(button(page, '全部标记为已读')).toBeDisabled();
  await page.getByRole('tab', { name: '已读' }).click();
  await panelGuide(page, '查看已读通知', '.notice-panel');
  await expect(page.locator('.notification-center')).not.toContainText('任务即将到期');
  await page.getByRole('tab', { name: '未读' }).click();
  await panelGuide(page, '查看未读通知', '.notice-panel');
  await expect(page.locator('.notification-center')).toContainText('任务即将到期');
  await button(page, '跳过').click();
  await expect(page.locator('.tour-overlay, .tour-hint, .notification-center')).toHaveCount(0);
  await expect(page).toHaveURL(developer);
  for (const name of ['notification_read', 'notification_delete', 'dashboard_save']) {
    expect(await calls(page, name)).toEqual([]);
  }
});

test('a reduced-motion text preview stays readable and can exit practice from the editor', async ({
  page,
}) => {
  await previewTour(page);
  await openComponentLibrary(page);
  await button(page, '自定义文本 2×2').click();
  await page.locator('[data-tour="practice-widget"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '修改文本' }).click();
  await page.getByRole('textbox', { name: '显示文本' }).fill('今天读书半小时');
  await panelGuide(page, '预览修改效果', '[data-tour="apply-text"]');
  await expect
    .poll(() =>
      page
        .locator('.text-preview .personal-text')
        .evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize)),
    )
    .toBeGreaterThan(14);
  await button(page, '跳过').click();
  await expect(page).toHaveURL(developer);
  await expect(page.locator('.tour-overlay, .tour-hint, .personal-editor')).toHaveCount(0);
  expect(await calls(page, 'dashboard_save')).toEqual([]);
});

test('the settings lesson keeps suggestions and full results clickable, then frames the chosen row', async ({
  page,
}) => {
  await previewWithoutHome(page);
  await button(page, '关闭').click();
  await spotlight(page, '快速找到设置项');
  await page.getByRole('combobox', { name: '搜索设置' }).fill('备份');
  const options = page.locator('.settings-search-popover');
  await expect(options).toBeVisible();
  const card = page.locator('.tour-panel');
  await expect
    .poll(async () => {
      const box = (await options.boundingBox())!;
      return (await card.boundingBox())!.x - box.x - box.width;
    })
    .toBeGreaterThan(0);
  await page.getByRole('option', { name: '显示所有结果' }).click();
  await spotlight(page, '查看搜索结果');
  const result = page.getByRole('button', { name: /恢复备份/ });
  const bounds = (await card.boundingBox())!;
  expect(bounds.x + bounds.width).toBeLessThan((await result.boundingBox())!.x);
  await result.click();
  await spotlight(page, '找到了');
  await expect(page).toHaveURL('/settings?section=data');
  const row = page.locator('#setting-restore-backup');
  await expect(row).toBeInViewport({ ratio: 1 });
  const frame = (await page.locator('.tour-frame').boundingBox())!;
  expect(Math.abs(frame.y + 5 - (await row.boundingBox())!.y)).toBeLessThan(1);
  await next(page);
  await expect(page).toHaveURL('/settings?section=data');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await pauseTourMove(page, () => page.locator('[data-tour-section="plugins"]').click());
  const turning = (await page.locator('.tour-frame').boundingBox())!;
  expect(turning.y + turning.height).toBeLessThan((await card.boundingBox())!.y);
  await finishTourMove(page);
  await button(page, '浏览').click();
  expect(await calls(page, 'plugin_market_open')).toEqual([{}]);
  await button(page, '跳过').click();
  await expect(page).toHaveURL(developer);
});

test('returning to storage before quitting resumes verification instead of skipping to plugins', async ({
  page,
}) => {
  await desktop(page, { step: 'plugins' });
  await page.goto('/');
  await button(page, '上一步').click();
  await expect(button(page, localOnly)).toBeEnabled();
  await page.reload();
  await expect(button(page, '添加存储源')).toBeEnabled();
  expect(await calls(page, 'onboarding_catalog')).toEqual([]);
  await button(page, localOnly).click();
  await next(page);
  await expect(button(page, '进入 Islune')).toBeVisible();
  await page.reload();
  await expect(button(page, '进入 Islune')).toBeVisible();
  expect(await calls(page, 'onboarding_catalog')).toEqual([]);
});

test('an unavailable catalog offers to defer instead of asking users to select an empty list', async ({
  page,
}) => {
  await desktop(page, { step: 'plugins', offline: true });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '安装官方插件' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('网络不可用');
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await button(page, '重试').click();
  await button(page, '稍后安装').click();
  await expect(button(page, '进入 Islune')).toBeVisible();
  expect(await calls(page, 'onboarding_catalog')).toHaveLength(2);
  expect(await calls(page, 'onboarding_install_plugin')).toEqual([]);
});

test('if the catalog is offline, setup can finish without losing plugin data', async ({ page }) => {
  await desktop(page, { step: 'plugins', offline: true, adopt: true });
  await page.goto('/');
  await button(page, '完成').click();
  await next(page);
  await expect(page.getByRole('alert')).toContainText('网络不可用');
  await expect(page.getByText(/official.notes/)).toBeVisible();
  await button(page, '稍后安装').click();
  await expect(button(page, '进入 Islune')).toBeVisible();
  expect(await calls(page, 'onboarding_install_plugin')).toEqual([]);
});

test('legacy installs can preview both flows and return to their original screen without saving settings', async ({
  page,
}) => {
  await desktop(page, { legacy: true });
  await page.goto(developer);
  await expect(button(page, '预演引导')).toBeVisible();
  await expect(page.locator('.setup,.tour-panel')).toHaveCount(0);
  const writes = await calls(page, 'setting_set');
  await button(page, '预演引导').click();
  await expect(page.locator('.setup-preview .setup')).toHaveAttribute(
    'data-tauri-drag-region',
    'deep',
  );
  await next(page);
  await expect(page.locator('.setup-options')).toHaveAttribute('data-tauri-drag-region', 'false');
  await next(page);
  await page.getByRole('tab', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await next(page);
  await next(page);
  await button(page, '添加存储源').click();
  await button(page, '保存并验证配置').click();
  await button(page, '完成').click();
  await expect(page.locator('.setup-verified')).toContainText('已完成');
  await next(page);
  await page.getByText('任务清单', { exact: true }).click();
  await next(page);
  await expect(page.getByText(/正在下载安装插件 · 任务清单/)).toBeVisible();
  await button(page, '进入 Islune').click();
  await expect(page.locator('.startup-splash')).toBeVisible();
  await expect(page.locator('.startup-splash')).toHaveAttribute('data-tauri-drag-region', 'deep');
  await expect(page.locator('.tour-panel')).toContainText('教程预演');
  await button(page, '跳过').click();
  await expect(page).toHaveURL(developer);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await button(page, '预演教程').click();
  await expect(page.locator('.tour-panel')).toContainText('从主页开始');
  await button(page, '跳过').click();
  await expect(page).toHaveURL(developer);
  await expect(button(page, '预演引导')).toBeVisible();
  for (const command of [
    'general_preference_set',
    'sync_configure',
    'storage_verify',
    'vault_initialize',
    'onboarding_catalog',
    'onboarding_inspect_plugin',
    'onboarding_install_plugin',
  ]) {
    expect(await calls(page, command)).toEqual([]);
  }
  expect(await calls(page, 'setting_set')).toEqual(writes);
});

test('a preview of a paired source continues directly from authorization to first sync and plugin restoration', async ({
  page,
}) => {
  await desktop(page);
  await page.goto(developer);
  await button(page, '预演引导').click();
  for (let step = 0; step < 4; step++) await next(page);
  await page.getByRole('button', { name: /从原设备快速配置/ }).click();
  await button(page, '连接源设备').click();
  await button(page, '模拟授权').click();
  await button(page, '完成').click();
  await expect(page.locator('.setup-verified')).toContainText('已完成');
  await next(page);
  await expect(page.getByRole('heading', { name: '恢复云端插件' })).toBeVisible();
  await button(page, '下载并安装').click();
  await expect(button(page, '进入 Islune')).toBeVisible();
  await button(page, '退出预演').click();
  await expect(button(page, '预演引导')).toBeEnabled();
  for (const command of [
    'sync_clone_receive',
    'storage_verify',
    'onboarding_catalog',
    'onboarding_inspect_plugin',
    'onboarding_install_plugin',
  ]) {
    expect(await calls(page, command)).toEqual([]);
  }
});
