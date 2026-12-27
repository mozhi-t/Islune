import { expect, test } from '@playwright/test';
import { seedPluginCache } from '../fixtures/plugin-cache';

test('navigation settings are searchable in the new category', async ({ page }) => {
  await page.goto('/settings?section=appearance');
  await seedPluginCache(page, {
    plugins: [
      {
        id: 'org.example.library',
        name: '文库',
        enabled: true,
        manifest: {
          entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
          contributes: {
            pages: [
              { id: 'library', name: '文库' },
              { id: 'shelves', name: '书架' },
            ],
          },
        },
      },
    ],
  });
  const search = page.getByRole('combobox', { name: '搜索设置' });
  for (const [query, title, target] of [
    ['显示文库', '显示文库', 'setting-show-library'],
    ['调整书架顺序', '调整书架顺序', 'setting-order-shelves'],
  ]) {
    await search.fill(query);
    const result = page.getByRole('option', { name: new RegExp(title) });
    await expect(result).toContainText('首页与导航');
    await result.click();
    await expect(page).toHaveURL(/section=home-navigation$/);
    await expect(page.locator(`#${target}`)).toBeInViewport();
  }
});

test('setting suggestions locate the selected row and clear the highlight', async ({ page }) => {
  await page.setViewportSize({ width: 780, height: 600 });
  await page.goto('/settings');
  const search = page.getByRole('combobox', { name: '搜索设置' });
  const navigation = page.getByRole('navigation', { name: '设置分类' });
  await expect(search).toBeVisible();
  const searchBox = (await search.boundingBox())!;
  const before = (await navigation.boundingBox())!;
  expect(searchBox.y + searchBox.height).toBeLessThan(before.y);
  expect(searchBox.x + searchBox.width).toBeLessThan(before.x + before.width);
  await search.click();
  await expect(page.locator('.inset-search-group')).toHaveCSS('outline-style', 'none');
  await page.evaluate(() => {
    const phases: string[] = [];
    let shownAt: number | undefined;
    const sampleArrival = () => {
      const target = document.getElementById('setting-restore-backup');
      if (!target?.hasAttribute('data-settings-target')) {
        requestAnimationFrame(sampleArrival);
        return;
      }
      document.documentElement.dataset.highlightArrival = getComputedStyle(
        target,
        '::before',
      ).opacity;
    };
    requestAnimationFrame(sampleArrival);
    document.documentElement.dataset.highlightPhases = '';
    const record = (event: TransitionEvent) => {
      if (
        event.propertyName !== 'opacity' ||
        event.pseudoElement !== '::before' ||
        !(event.target instanceof HTMLElement) ||
        event.target.id !== 'setting-restore-backup'
      )
        return;
      const showing = event.target.hasAttribute('data-settings-highlight');
      if (event.type === 'transitionend' && showing) shownAt = event.timeStamp;
      if (event.type === 'transitionrun' && !showing && shownAt !== undefined)
        document.documentElement.dataset.highlightHold = String(event.timeStamp - shownAt);
      phases.push(`${event.type}:${showing ? 'in' : 'out'}`);
      document.documentElement.dataset.highlightPhases = phases.join(',');
    };
    document.addEventListener('transitionrun', record);
    document.addEventListener('transitionend', record);
  });
  await search.fill('恢复备份');
  await page.getByRole('option', { name: /恢复备份/ }).click();

  await expect(page).toHaveURL(/section=data$/);
  const target = page.locator('#setting-restore-backup');
  await expect(target).toBeInViewport();
  await expect(target).toHaveAttribute('data-settings-highlight', '');
  await expect(target.getByRole('button', { name: '选择备份' })).toBeFocused();
  await expect(target).toHaveCSS('outline-style', 'none');
  expect(await navigation.boundingBox()).toEqual(before);
  await expect(page.locator('html')).toHaveAttribute('data-highlight-arrival', '0');
  await expect(page.locator('html')).toHaveAttribute(
    'data-highlight-phases',
    'transitionrun:in,transitionend:in,transitionrun:out,transitionend:out',
  );
  const hold = Number(await page.locator('html').getAttribute('data-highlight-hold'));
  expect(hold).toBeGreaterThanOrEqual(990);
  expect(hold).toBeLessThan(1400);
  await expect(target).not.toHaveAttribute('data-settings-target', '');

  await search.fill('勿扰');
  await expect(page.getByRole('option', { name: /勿扰模式/ })).toBeVisible();
  await search.press('ArrowDown');
  await search.press('Enter');
  const disturbance = page.locator('#setting-do-not-disturb');
  await expect(disturbance).toHaveAttribute('data-settings-highlight', '');
  const toggle = disturbance.getByRole('switch');
  const switchTrack = disturbance.locator('[data-slot="switch-control"]');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveCSS('outline-style', 'none');
  await expect(switchTrack).toHaveCSS('box-shadow', 'none');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await expect(switchTrack).not.toHaveCSS('box-shadow', 'none');
});

test('showing all results exposes the remaining matches and supports refining the search', async ({
  page,
}) => {
  await page.goto('/settings');
  const search = page.getByRole('combobox', { name: '搜索设置' });
  await search.fill('备份');
  await expect(page.getByRole('option')).toHaveCount(6);
  await expect(page.getByRole('option', { name: '显示所有结果' })).toBeVisible();
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: '搜索结果', exact: true })).toBeVisible();
  const resultsSearch = page.getByRole('searchbox', { name: '搜索设置' });
  await expect(resultsSearch).toHaveValue('备份');
  await expect(resultsSearch).toBeFocused();
  const results = page.getByRole('region', { name: '搜索结果内容' });
  const matches = results.getByRole('list').getByRole('button');
  expect(await matches.count()).toBeGreaterThan(5);
  const secondMatch = matches.nth(1);
  await expect(secondMatch).toHaveCSS('border-radius', '12px');
  await expect(secondMatch).toHaveCSS('border-top-width', '1px');
  await expect(secondMatch).not.toHaveCSS('box-shadow', 'none');
  await resultsSearch.press('Tab');
  await page.getByRole('button', { name: '清空搜索' }).press('Tab');
  await matches.first().press('Tab');
  await expect(secondMatch).toBeFocused();
  await expect(secondMatch).toHaveCSS('outline-style', 'solid');

  await resultsSearch.fill('SQLite 容量');
  await expect(search).toHaveValue('SQLite 容量');
  await expect(matches).toHaveCount(1);
  await results.getByRole('button', { name: /数据库存储/ }).click();
  await expect(page.locator('#setting-database-usage')).toHaveAttribute(
    'data-settings-highlight',
    '',
  );
  await page.goBack();
  await expect(resultsSearch).toHaveValue('SQLite 容量');
  await resultsSearch.fill('不存在的设置名称');
  await expect(results.getByRole('status')).toHaveText('找不到匹配的设置');
  await page.getByRole('button', { name: '清空搜索' }).click();
  await expect(results.getByRole('status')).toHaveText('输入关键词以搜索设置');
});

test('search waits for a setting that mounts after its page loads', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('combobox', { name: '搜索设置' }).fill('同步间隔');
  await page.getByRole('option', { name: /同步间隔/ }).click();
  await expect(page).toHaveURL(/section=sync$/);
  await expect(page.locator('#setting-sync-interval')).toHaveCount(0);
  await page.evaluate(async () => {
    const source = Array.from(document.scripts).find((script) =>
      script.src.includes('/src/main.tsx'),
    )!.src;
    const { queryClient } = await import(/* @vite-ignore */ source);
    await queryClient.cancelQueries({ queryKey: ['sync.status'] });
    queryClient.setQueryData(['sync.status'], {
      config: {
        vaultId: 'test',
        endpoint: 'https://s3.example.com',
        region: 'local',
        bucket: 'test',
        prefix: '',
        pathStyle: true,
        storageSourceEnabled: true,
        storageSourceVerification: { state: 'healthy' },
        enabled: false,
        syncIntervalMinutes: 15,
        localBackupEnabled: false,
        localBackupIntervalHours: 24,
        cloudBackupEnabled: false,
        cloudBackupIntervalHours: 24,
      },
      configured: true,
      phase: 'idle',
    });
  });
  const target = page.locator('#setting-sync-interval');
  await expect(target).toHaveAttribute('data-settings-highlight', '');
  await expect(target).toBeInViewport();
  await expect(target.getByRole('textbox', { name: '同步间隔（分钟）' })).toBeFocused();
});

test('privacy controls are searchable in their own category', async ({ page }) => {
  await page.goto('/settings?section=data');
  const search = page.getByRole('combobox', { name: '搜索设置' });
  await search.fill('防截屏');
  await page.getByRole('option', { name: '防截屏模式' }).click();
  await expect(page).toHaveURL(/section=privacy/);
  await expect(page.getByRole('heading', { name: '隐私与数据安全', exact: true })).toBeVisible();
  await search.fill('本地数据库加密');
  await page.getByRole('option', { name: '本地数据库加密' }).click();
  await expect(page.getByRole('switch', { name: '本地数据库加密' })).toBeVisible();
  await search.fill('插件隔离');
  await expect(page.getByRole('option', { name: '插件隔离', exact: true })).toHaveCount(0);
});
