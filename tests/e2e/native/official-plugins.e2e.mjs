import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertDenied,
  completeOnboarding,
  invoke,
  invokeResult,
  navigate,
  switchToOtherWindow,
} from './helpers.mjs';

describe('independent signed plugins', function () {
  const pages = [];
  let release;
  before(async function () {
    if (!process.env.ISLUNE_PLUGIN_CATALOG_DIR) this.skip();
    await completeOnboarding();
    const failure = await invoke('startup_load');
    assert.equal(failure, null, failure?.message);
    const items = await invoke('plugin_list');
    release = JSON.parse(
      await readFile(join(process.env.ISLUNE_PLUGIN_CATALOG_DIR, 'manifest.json'), 'utf8'),
    );
    assert.ok(release.plugins.length);
    const routes = new Set(['/settings', '/plugins', '/plugin']);
    for (const plugin of items) {
      const { entrypoints, contributes } = plugin.manifest;
      if (!plugin.enabled || entrypoints?.surface !== 'embedded' || !entrypoints.ui) continue;
      for (const page of contributes?.pages ?? []) {
        if (page.entrypoint || (page.path && page.path !== entrypoints.ui)) continue;
        const short = '/' + page.id;
        const path =
          /^\/[a-z0-9_-]+$/.test(short) && !routes.has(short)
            ? short
            : '/plugin/' + encodeURIComponent(plugin.id) + '/' + encodeURIComponent(page.id);
        routes.add(path);
        pages.push({ path, id: plugin.id, pageId: page.id });
      }
    }
  });

  it('installs every signed package and opens its declared embedded pages', async () => {
    const items = await invoke('plugin_list');
    assert.equal(await invoke('catalog_plugin_update_status'), null);
    assert.equal(new Set(release.plugins.map((item) => item.id)).size, release.plugins.length);
    for (const { id, version } of release.plugins) {
      const plugin = items.find((item) => item.id === id);
      assert.equal(plugin?.managed, true, id);
      assert.equal(plugin.version, version, id);
      const installed = await readdir(join(process.env.ISLUNE_DATA_DIR, 'plugins', id));
      assert.ok(installed.includes('signature.json'), id);
    }

    for (const { id, path } of pages) {
      await navigate(path);
      const frame = await $('main .plugin-surface:not([hidden]) iframe.plugin-surface-frame');
      await frame.waitForExist({ timeout: 10_000 });
      try {
        await browser.waitUntil(async () => (await frame.getAttribute('data-ready')) === 'true', {
          timeout: 16_000,
        });
      } catch (error) {
        const src = await frame.getAttribute('src');
        await browser.switchFrame(frame);
        const documentStatus = await browser.execute(() => ({
          location: location.href,
          readyState: document.readyState,
          root: document.getElementById('root')?.childElementCount,
          body: document.body?.textContent?.trim().slice(0, 180),
          resources: performance.getEntriesByType('resource').map((entry) => entry.name),
        }));
        await browser.switchFrame(null);
        throw new Error(
          `Plugin iframe ${id} did not become ready at ${src}: ${JSON.stringify(documentStatus)}`,
          { cause: error },
        );
      }
      for (const [width, height] of [
        [1440, 900],
        [780, 600],
      ]) {
        await browser.setWindowSize(width, height);
        await browser.waitUntil(
          async () =>
            browser.execute(() => {
              const pane = document.querySelector('main.content');
              const content = pane?.querySelector(
                '.plugin-surface:not([hidden]) iframe.plugin-surface-frame',
              );
              if (!pane || !content) return false;
              const a = pane.getBoundingClientRect();
              const b = content.getBoundingClientRect();
              return (
                Math.abs(a.left - b.left) < 2 &&
                Math.abs(a.top - b.top) < 2 &&
                Math.abs(a.right - b.right) < 2 &&
                Math.abs(a.bottom - b.bottom) < 2
              );
            }),
          { timeoutMsg: `${id} should fill the host at ${width} × ${height}` },
        );
      }
      await browser.switchFrame(frame);
      assert.ok(await browser.execute(() => document.body.childElementCount > 0), id);
      await browser.switchFrame(null);
    }
  });

  it('resolves SDK resource links to declared pages and preserves query and anchor', async function () {
    const page = pages.find(({ path }) => !path.startsWith('/plugin/'));
    if (!page) this.skip();
    await navigate('/');
    await browser.execute(({ id, pageId }) => {
      history.pushState(
        null,
        '',
        '/plugin/' +
          encodeURIComponent(id) +
          '/' +
          encodeURIComponent(pageId) +
          '?source=bookmark#saved',
      );
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, page);
    await browser.waitUntil(
      async () =>
        browser.execute(
          (path) =>
            location.pathname === path &&
            location.search === '?source=bookmark' &&
            location.hash === '#saved' &&
            !!document.querySelector(
              'main .plugin-surface:not([hidden]) iframe[data-ready="true"]',
            ),
          page.path,
        ),
      { timeout: 16_000 },
    );
  });

  it('can run the installed widget entrypoints through WASM', async () => {
    const { widgets = [] } = await invoke('plugin_contributions');
    const entries = widgets.filter(({ entrypoint }) => entrypoint);
    assert.ok(entries.length > 0);
    for (const { pluginId: id, entrypoint } of entries) {
      const view = await invoke('plugin_invoke', { id, entrypoint, payload: {} });
      assert.ok(view?.type, `${id}.${entrypoint} did not return a widget`);
    }
  });

  it('releases startup frames, promotes an intent preview, and preserves visited pages', async function () {
    if (!pages.length) this.skip();
    await navigate('/settings');
    const general = await $('button=通用');
    await general.waitForClickable();
    await general.click();
    const preload = await $('#setting-preload-plugins [data-slot="switch-control"]');
    await preload.scrollIntoView();
    await preload.waitForClickable();
    await preload.click();
    await browser.waitUntil(
      async () => (await invoke('setting_get', { key: 'general.preferences' })).preloadPlugins,
    );
    const retain = await $('#setting-retain-plugin-pages [data-slot="switch-control"]');
    await retain.scrollIntoView();
    await retain.waitForClickable();
    await retain.click();
    await browser.waitUntil(
      async () => (await invoke('setting_get', { key: 'general.preferences' })).retainPluginPages,
    );
    await navigate('/');
    await browser.refresh();

    await browser.execute(() => {
      const selector = 'main .plugin-surface[hidden] iframe.plugin-surface-frame';
      window.startupFrames = { maximum: 0, titles: new Set() };
      const collect = () => {
        const frames = document.querySelectorAll(selector);
        window.startupFrames.maximum = Math.max(window.startupFrames.maximum, frames.length);
        for (const frame of frames) window.startupFrames.titles.add(frame.title);
      };
      const observer = new MutationObserver(collect);
      observer.observe(document, { attributes: true, childList: true, subtree: true });
      window.stopStartupFrameObserver = () => observer.disconnect();
      collect();
    });
    try {
      await browser.waitUntil(
        () =>
          browser.execute(
            (required) =>
              window.startupFrames.titles.size >= required &&
              !document.querySelector('main .plugin-surface[hidden]'),
            new Set(pages.map((page) => page.id)).size,
          ),
        { timeout: 55_000 },
      );
    } catch (error) {
      const state = await browser.execute(() => ({
        route: location.href,
        titles: [...window.startupFrames.titles],
        hidden: Array.from(
          document.querySelectorAll('main .plugin-surface[hidden] iframe'),
          (frame) => [frame.title, frame.dataset.ready],
        ),
      }));
      const preferences = await invoke('setting_get', { key: 'general.preferences' });
      throw new Error(
        `Startup should release the last temporary frame: ${JSON.stringify({ state, preferences })}`,
        { cause: error },
      );
    }
    assert.equal(
      await browser.execute(() => {
        window.stopStartupFrameObserver();
        return window.startupFrames.maximum;
      }),
      1,
    );

    const [{ path }, next] = pages;
    const link = await $(`.sidebar a.nav-item[href="${path}"]`);
    await link.moveTo();
    const frame = await $('main .plugin-surface[hidden] iframe.plugin-surface-frame');
    await frame.waitForExist();
    assert.equal(await frame.isDisplayed(), false);
    await browser.execute(() => {
      window.visitedFrame = document.querySelector(
        'main .plugin-surface[hidden] iframe.plugin-surface-frame',
      );
    });
    await link.click();
    await frame.waitForDisplayed();
    const isSameFrame = () =>
      browser.execute(
        () =>
          window.visitedFrame?.isConnected === true &&
          window.visitedFrame.matches(
            'main .plugin-surface:not([hidden]) iframe.plugin-surface-frame',
          ) &&
          window.visitedFrame.getBoundingClientRect().width > 0,
      );
    assert.ok(await isSameFrame());
    await navigate(next?.path ?? '/');
    await frame.waitForDisplayed({ reverse: true });
    assert.ok(await frame.isExisting());
    await navigate(path);
    await frame.waitForDisplayed();
    assert.ok(await isSameFrame());
  });

  it('uninstalls and verifies offline packages before restoring their permissions', async function () {
    const { id } = release.plugins[0];
    const installed = async () => (await invoke('plugin_list')).find((item) => item.id === id);
    const previous = await installed();
    assert.ok(previous);
    const root = join(process.env.ISLUNE_DATA_DIR, 'plugins');
    await invoke('plugin_uninstall', { id, purge: false });
    assert.equal(await installed(), undefined);
    assert.ok(!(await readdir(root)).includes(id));
    assert.ok((await readdir(join(root, '.offline', id))).includes('signature.json'));
    assertDenied(await invokeResult('plugin_catalog_restore', { id }));
    const main = await browser.getWindowHandle();
    try {
      await invoke('plugin_market_open');
      await switchToOtherWindow(
        main,
        () => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'marketplace',
      );
      await invoke('plugin_catalog_restore', { id });
      await browser.closeWindow();
    } finally {
      await browser.switchToWindow(main);
    }
    const restored = await installed();
    assert.equal(restored.version, previous.version);
    assert.equal(restored.enabled, true);
    assert.deepEqual(restored.grantedPermissions, previous.grantedPermissions);
    assert.ok(!(await readdir(join(root, '.offline'))).includes(id));
  });
});
