import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { seedPluginCache } from '../fixtures/plugin-cache';

test('official plugin forms dispatch submit events while blocking native form navigation', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32' });
  });
  const frameOrigin = 'http://islune-surface.official.task-list.plugins.localhost';
  await page.route(frameOrigin + '/index.html?*', (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      headers: {
        'content-security-policy': "default-src 'none'; script-src 'self'; form-action 'none'",
      },
      body: `<form id="task" action="/raw-submit">
        <label>任务描述<input name="title" required></label>
      </form>
      <button type="submit" form="task">保存任务</button>
      <form action="/raw-submit"><button>直接提交</button></form>
      <output aria-label="已保存的任务"></output>
      <output aria-label="安全策略"></output>
      <script src="/form-test.js"></script>`,
    }),
  );
  await page.route(frameOrigin + '/form-test.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `parent.postMessage({ type: 'islune-plugin-ready' }, '*');
        document.querySelector('#task').addEventListener('submit', (event) => {
          event.preventDefault();
          document.querySelector('output').value = new FormData(event.target).get('title');
        });
        document.addEventListener('securitypolicyviolation', (event) => {
          document.querySelector('[aria-label="安全策略"]').value = event.effectiveDirective;
        });`,
    }),
  );
  let nativeSubmissions = 0;
  await page.route(frameOrigin + '/raw-submit**', (route) => {
    nativeSubmissions++;
    return route.abort();
  });
  await page.goto('/task-list');
  await seedPluginCache(page, {
    plugins: [
      {
        id: 'official.task-list',
        name: '任务清单',
        version: '1.0.1',
        managed: true,
        enabled: true,
        manifest: {
          entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
          contributes: { pages: [{ id: 'task-list' }] },
        },
      },
    ],
  });

  const iframe = page.locator('iframe[title="任务清单"]');
  await expect(iframe).toHaveAttribute('data-ready', 'true');
  const frame = iframe.contentFrame();
  await frame.getByRole('textbox', { name: '任务描述' }).fill('核对保存任务');
  await frame.getByRole('button', { name: '保存任务' }).click();
  await expect(frame.getByLabel('已保存的任务')).toHaveText('核对保存任务');
  await frame.getByRole('button', { name: '直接提交' }).click();
  await expect(frame.getByLabel('安全策略')).toHaveText('form-action');
  expect(nativeSubmissions).toBe(0);
});

test('a packaged plugin page can be retried after failing to load', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32' });
  });
  await page.clock.install();
  await page.route(
    'http://islune-surface.official.notes.plugins.localhost/index.html?*',
    async (route) => {
      const attempt = new URL(route.request().url()).searchParams.get('attempt');
      if (attempt === '0') return route.fulfill({ status: 504 });
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<h1>笔记</h1><script>parent.postMessage({type:"islune-plugin-ready"}, "*")</script>',
      });
    },
  );
  await page.goto('/notes?id=example');
  await seedPluginCache(page, {
    plugins: [
      {
        id: 'official.notes',
        name: '笔记',
        version: '1.0.0',
        managed: true,
        enabled: true,
        manifest: {
          entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
          contributes: { pages: [{ id: 'notes' }] },
        },
      },
    ],
  });
  const iframe = page.locator('iframe[title="笔记"]');
  await expect(iframe).toHaveAttribute('src', /route=%2Fnotes%3Fid%3Dexample/);
  const star = page.getByRole('status', { name: '正在加载页面' }).locator('.islune-star');
  await expect(star).toHaveCSS('width', '88px');
  expect(
    await star.evaluate((svg) =>
      svg.getAnimations({ subtree: true }).map(({ effect }) => effect?.getTiming().direction),
    ),
  ).toEqual(['alternate', 'alternate', 'alternate', 'alternate']);
  await page.clock.fastForward(11_000);
  await expect(page.getByText('插件页面加载失败')).toBeVisible();
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(iframe).toHaveAttribute('data-ready', 'true');
  await expect(iframe.contentFrame().getByRole('heading', { name: '笔记' })).toBeVisible();
});

test('the public embedded SDK acknowledges empty saves, waits for writes and reports failures', async ({
  page,
}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Win32' }));
  const source = stripTypeScriptTypes(readFileSync('packages/plugin-sdk/src/embedded.ts', 'utf8'));
  await page.route(
    'http://islune-surface.org.example.editor.plugins.localhost/index.html?*',
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body:
          '<script type="module">' + source + '\nwindow.editor=embedded;embedded.ready()</script>',
      }),
  );
  await page.goto('/plugin/org.example.editor/editor');
  await seedPluginCache(page, {
    plugins: [
      {
        id: 'org.example.editor',
        name: 'Editor',
        version: '1.0.0',
        enabled: true,
        managed: false,
        manifest: {
          entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
          contributes: { pages: [{ id: 'editor' }] },
        },
      },
    ],
  });
  const iframe = page.locator('iframe[title="Editor"]');
  await expect(iframe).toHaveAttribute('data-ready', 'true');
  const flush = () =>
    page.evaluate(async () => {
      const path = '/src/services/autosave.ts';
      const { flushAll } = await import(path);
      await flushAll();
    });
  await flush();
  const frame = iframe.contentFrame().locator('body');
  await frame.evaluate(
    `window.stopSaving=editor.onFlush(async()=>{await new Promise(resolve=>setTimeout(resolve,20));document.body.textContent='saved'})`,
  );
  await flush();
  expect(await frame.textContent()).toBe('saved');
  await frame.evaluate(
    `window.stopSaving();window.stopSaving=editor.onFlush(()=>{throw new Error('write failed')})`,
  );
  await expect(flush()).rejects.toThrow('插件更改尚未保存');
  await frame.evaluate('window.stopSaving()');
  await flush();
});
