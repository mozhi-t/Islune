import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { completeOnboarding, invoke, navigate } from './helpers.mjs';

describe('independent official plugins', function () {
  before(async function () {
    if (!process.env.ISLUNE_OFFICIAL_PLUGIN_DIR) this.skip();
    await completeOnboarding();
  });

  it('installs all signed packages and opens their isolated page', async () => {
    const items = await invoke('plugin_list');
    assert.equal(await invoke('official_plugin_update_status'), null);
    const release = JSON.parse(
      await readFile(join(process.env.ISLUNE_OFFICIAL_PLUGIN_DIR, 'manifest.json'), 'utf8'),
    );
    const ids = ['notes', 'task-list', 'fragments', 'subscriptions', 'whiteboard'];
    for (const slug of ids) {
      const id = 'official.' + slug;
      const plugin = items.find((item) => item.id === id);
      assert.equal(plugin?.official, true, id);
      assert.equal(plugin.version, release.plugins.find((entry) => entry.id === id).version, id);
      assert.equal(plugin.entrypoints?.ui, 'ui/index.html', id);
      const installed = await readdir(join(process.env.ISLUNE_DATA_DIR, 'plugins', id));
      assert.ok(installed.includes('signature.json'), id);
    }

    for (const slug of ids) {
      await navigate('/' + slug);
      const frame = await $('iframe.official-plugin-frame');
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
          `Plugin iframe ${slug} did not become ready at ${src}: ${JSON.stringify(documentStatus)}`,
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
              const content = pane?.querySelector('iframe.official-plugin-frame');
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
          { timeoutMsg: `${slug} should fill the host at ${width} × ${height}` },
        );
        await browser.switchFrame(frame);
        await browser.waitUntil(
          async () =>
            browser.execute((taskList) => {
              const page = document.querySelector('.official-page-content');
              if (!page || page.clientWidth <= 0 || page.scrollWidth > page.clientWidth + 1)
                return false;
              if (Math.abs(page.getBoundingClientRect().bottom - innerHeight) >= 2) return false;
              if (!taskList) return true;
              const sidebar = document.querySelector('.task-sidebar');
              const action = document.querySelector('.task-add-slot');
              return (
                action &&
                innerHeight - action.getBoundingClientRect().bottom < 28 &&
                sidebar &&
                sidebar.scrollWidth <= sidebar.clientWidth + 1
              );
            }, slug === 'task-list'),
          { timeoutMsg: `${slug} should fit the frame at ${width} × ${height}` },
        );
        await browser.switchFrame(null);
      }
      await browser.switchFrame(frame);
      assert.ok(
        await browser.execute(() => document.getElementById('root').childElementCount > 0),
        slug,
      );
      assert.deepEqual(
        await browser.execute(async () => {
          const latin = await document.fonts.load('400 14px "HarmonyOS Sans"', 'Islune');
          const chinese = await document.fonts.load('400 14px "HarmonyOS Sans SC"', '星序');
          return [
            getComputedStyle(document.body).fontFamily.startsWith('"HarmonyOS Sans"'),
            latin[0]?.status,
            chinese[0]?.status,
          ];
        }),
        [true, 'loaded', 'loaded'],
        `${slug} uses the built-in Latin and Chinese fonts`,
      );
      await browser.switchFrame(null);
    }
  });

  it('releases startup frames, promotes an intent preview, and preserves visited pages', async () => {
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
      const selector = 'main .official-plugin-surface[hidden] iframe.official-plugin-frame';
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
            () =>
              window.startupFrames.titles.has('白板') &&
              !document.querySelector('main .official-plugin-surface[hidden]'),
          ),
        { timeout: 55_000 },
      );
    } catch (error) {
      const state = await browser.execute(() => ({
        route: location.href,
        titles: [...window.startupFrames.titles],
        hidden: Array.from(
          document.querySelectorAll('main .official-plugin-surface[hidden] iframe'),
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

    const notesLink = await $('.sidebar a.nav-item[href="/notes"]');
    await notesLink.moveTo();
    const notes = await $('iframe.official-plugin-frame[title="笔记"]');
    await notes.waitForExist();
    assert.equal(await notes.isDisplayed(), false);
    await browser.execute(() => {
      window.visitedNotes = document.querySelector('iframe[title="笔记"]');
    });
    await notesLink.click();
    await notes.waitForDisplayed();
    assert.ok(
      await browser.execute(
        () => window.visitedNotes === document.querySelector('iframe[title="笔记"]'),
      ),
    );
    await navigate('/task-list');
    assert.equal(await notes.isDisplayed(), false);
    assert.ok(await notes.isExisting());
    await navigate('/notes');
    await notes.waitForDisplayed();
    assert.ok(
      await browser.execute(
        () => window.visitedNotes === document.querySelector('iframe[title="笔记"]'),
      ),
    );
  });
});
