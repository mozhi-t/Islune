import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { completeOnboarding, invoke, navigate } from './helpers.mjs';

describe('independent official plugins', function () {
  before(function () {
    if (!process.env.ISLUNE_OFFICIAL_PLUGIN_DIR) this.skip();
  });

  it('installs all signed packages and opens their isolated page', async () => {
    if (await browser.execute(() => window.__ISLUNE_VAULT_LOCKED__ === true)) {
      await $('button=创建数据库').waitForDisplayed({ timeout: 30_000 });
      await $('button=创建数据库').click();
      await browser.waitUntil(
        async () => {
          for (const handle of await browser.getWindowHandles()) {
            await browser.switchToWindow(handle);
            if (await browser.execute(() => window.__ISLUNE_VAULT_LOCKED__ !== true)) return true;
          }
          return false;
        },
        { timeout: 85_000 },
      );
    }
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

    await completeOnboarding();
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
      await browser.switchFrame(null);
    }
  });
});
