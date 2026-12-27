import { expect, test } from '@playwright/test';
import { seedPluginCache } from '../fixtures/plugin-cache';

test('a registered embedded page redirects its qualified link and preserves query and anchor', async ({
  page,
}) => {
  const link = '/plugin/org.example.events/agenda?date=2026-11-05&id=sample#entry';
  await page.goto(link);
  await expect(page.getByText('插件页面不可用')).toBeVisible();
  await expect(page).toHaveURL(link);
  await seedPluginCache(page, {
    plugins: [
      {
        id: 'org.example.events',
        name: 'Agenda',
        enabled: true,
        manifest: {
          entrypoints: { ui: 'ui/index.html', surface: 'embedded' },
          contributes: { pages: [{ id: 'agenda', name: 'Agenda' }] },
        },
      },
    ],
  });
  await expect(page).toHaveURL(/\/agenda\?date=2026-11-05&id=sample#entry$/);
  expect(new URL(page.url()).pathname).toBe('/agenda');
});

test('unregistered page links keep their path and show plugin management', async ({ page }) => {
  for (const path of ['/calendar', '/library', '/sample', '/another-page']) {
    await page.goto(path);
    await expect(page.getByText('这个插件不可用')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe(path);
    await expect(page.getByRole('button', { name: '管理插件' })).toBeVisible();
  }
  await page.getByRole('button', { name: '管理插件' }).click();
  await expect(page).toHaveURL(/section=plugins/);
});
