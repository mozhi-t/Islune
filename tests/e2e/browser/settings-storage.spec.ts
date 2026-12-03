import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

test('storage analysis sweeps into view, shows plugin usage, and refreshes local totals', async ({
  page,
}) => {
  await page.route('**/src/services/core.ts*', async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const declaration = 'export async function call(command, args = {}) {';
    expect(source).toContain(declaration);
    await route.fulfill({
      response,
      body: source.replace(
        declaration,
        `${declaration}
          if (['data_info', 'data_storage_analysis', 'open_data_directory'].includes(command)) {
            return window.storageFixture(command);
          }`,
      ),
    });
  });
  await page.addInitScript(() => {
    const host = window as Window & {
      storageFixture?: (command: string) => unknown;
      finishStorageCalculation?: () => void;
    };
    let cachedBytes = 3_000_000;
    let calculations = 0;
    host.storageFixture = (command) => {
      switch (command) {
        case 'data_info':
          return { dataDirectory: 'C:\\Islune\\data' };
        case 'open_data_directory':
          document.documentElement.dataset.openedDataDirectory = 'true';
          return null;
        case 'data_storage_analysis': {
          document.documentElement.dataset.storageCalculations = String(++calculations);
          const logBytes = calculations === 3 ? 5_000 : 0;
          const databaseBytes = logBytes ? 739_265_000 : 1_000_000;
          const report = {
            totalBytes: databaseBytes + cachedBytes + logBytes,
            skippedEntries: 0,
            scannedAt: '2026-11-21T00:00:00.000Z',
            categories: [
              {
                id: 'database',
                bytes: databaseBytes,
                fileCount: 1,
                entries: [
                  {
                    path: 'user_data\\workspace.db',
                    directory: false,
                    bytes: databaseBytes,
                    fileCount: 1,
                  },
                ],
              },
              {
                id: 'cache',
                bytes: cachedBytes,
                fileCount: cachedBytes ? 4 : 0,
                entries: cachedBytes
                  ? [{ path: 'cache\\images', directory: true, bytes: cachedBytes, fileCount: 4 }]
                  : [],
              },
              {
                id: 'logs',
                bytes: logBytes,
                fileCount: logBytes ? 1 : 0,
                entries: logBytes
                  ? [{ path: 'app.log', directory: false, bytes: logBytes, fileCount: 1 }]
                  : [],
              },
            ],
            database: {
              Ok: {
                pageSize: 4096,
                pageCount: 256,
                tableBytes: 524_288,
                indexBytes: 262_144,
                freeBytes: 131_072,
                internalBytes: 131_072,
                plugins: [
                  { id: 'official.notes', name: '笔记', bytes: 512_000 },
                  { id: 'official.fragments', name: '碎片笔记', bytes: 8_000 },
                ],
              },
            },
          };
          cachedBytes = 0;
          return new Promise((resolve) => {
            host.finishStorageCalculation = () => {
              delete host.finishStorageCalculation;
              resolve(report);
            };
          });
        }
        default:
          throw new Error(`Unexpected fixture command ${command}`);
      }
    };
  });

  await page.setViewportSize({ width: 1440, height: 530 });
  await page.goto('/settings');
  const navigation = page.getByRole('navigation', { name: '设置分类' });
  await navigation.getByRole('button', { name: '数据管理', exact: true }).click();
  const group = page.getByRole('region', { name: '存储分析', exact: true });
  const analysis = group.getByRole('region', { name: '总体存储', exact: true });
  const database = group.getByRole('region', { name: '数据库存储', exact: true });
  await expect(group.locator(':scope > .setting-group-panel')).toHaveCount(2);
  const databaseSlice = analysis.locator('.storage-donut-slice[data-category="database"]');
  const cacheSlice = analysis.locator('.storage-donut-slice[data-category="cache"]');
  const refresh = group.getByRole('button', { name: /刷新/ });
  await expect(refresh).toBeDisabled();
  await expect(refresh.locator('svg')).toHaveCount(1);
  await expect(refresh.locator('svg')).toHaveCSS('animation-name', 'none');
  await expect(analysis.locator('.storage-overview-total')).toContainText('正在计算…');
  await expect(analysis.getByText('目录空间占比计算中…')).toBeVisible();
  await expect(analysis.getByRole('region', { name: '目录占用明细' })).toContainText('计算中…');
  await expect(analysis.locator('.storage-donut-slice')).toHaveCount(0);
  await expect(database.locator('.storage-db-overview')).toHaveText('正在计算…');
  await expect(database.locator('.storage-meters')).toContainText('计算中…');
  await expect(database.getByRole('meter')).toHaveCount(0);
  await expect(database.getByRole('button', { name: /插件占用.*计算中/ })).toBeDisabled();
  await mkdir('.test-runtime/ui', { recursive: true });
  await page.setViewportSize({ width: 1440, height: 850 });
  await page.screenshot({ path: '.test-runtime/ui/storage-calculating.png' });
  await page.setViewportSize({ width: 1440, height: 530 });
  const finishCalculation = () =>
    page.evaluate(() =>
      (window as Window & { finishStorageCalculation: () => void }).finishStorageCalculation(),
    );
  await finishCalculation();
  await expect(analysis.getByRole('list', { name: '目录空间占比' })).toContainText('25%');
  const sweep = analysis.locator('.storage-donut-sweep');
  await expect(sweep).toHaveCSS('animation-name', 'storage-sweep');
  const midpoint = await sweep.evaluate((element) => {
    const [animation] = element.getAnimations();
    animation.pause();
    animation.currentTime = 450;
    return parseFloat(getComputedStyle(element).strokeDashoffset);
  });
  expect(midpoint).toBeCloseTo(0.5, 2);
  const halfSweep = await analysis.locator('.storage-donut').screenshot({
    path: '.test-runtime/ui/storage-sweep-midpoint.png',
  });
  const [topRight, bottomRight, topLeft, bottomLeft] = await page.evaluate(async (png) => {
    const chart = new Image();
    chart.src = `data:image/png;base64,${png}`;
    await chart.decode();
    const canvas = document.createElement('canvas');
    canvas.width = chart.width;
    canvas.height = chart.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(chart, 0, 0);
    return [
      [0.78, 0.22],
      [0.78, 0.78],
      [0.22, 0.22],
      [0.22, 0.78],
    ].map(([x, y]) =>
      Array.from(context.getImageData(x * chart.width, y * chart.height, 1, 1).data),
    );
  }, halfSweep.toString('base64'));
  expect(topRight[2] - topRight[0]).toBeGreaterThan(100);
  expect(bottomRight[0] - bottomRight[2]).toBeGreaterThan(100);
  expect(topLeft).toEqual(bottomLeft);
  await sweep.evaluate((element) => element.getAnimations()[0].finish());
  await expect(sweep).toHaveCSS('stroke-dashoffset', '0px');
  const tableMeter = database.getByRole('meter', { name: '表数据', exact: true });
  const databaseDigits = database.locator('.storage-rolling-size');
  await expect(tableMeter).not.toBeInViewport();
  await expect(tableMeter.locator('.meter__fill')).toHaveCSS('animation-name', 'none');
  await expect(databaseDigits.locator('.storage-digit-glyph').first()).toHaveCSS(
    'animation-name',
    'none',
  );
  const ring = (await analysis.locator('.storage-donut').boundingBox())!;
  await page.mouse.move(ring.x + ring.width * 0.78, ring.y + ring.height * 0.22);
  await expect(cacheSlice).toHaveCSS('opacity', '0.24');
  await expect(databaseSlice).toHaveCSS('opacity', '1');
  await analysis.getByRole('heading', { name: '总体存储' }).hover();
  await expect(cacheSlice).toHaveCSS('opacity', '1');

  const databaseFiles = analysis.getByRole('button', { name: /当前数据库/ });
  await databaseFiles.focus();
  await expect(cacheSlice).toHaveCSS('opacity', '0.24');
  await databaseFiles.press('Enter');
  await expect(analysis.getByText('user_data\\workspace.db', { exact: true })).toBeVisible();
  await expect(tableMeter).toHaveAttribute('aria-valuetext', '0.52 MB，占 50%');
  await expect(database.getByRole('meter')).toHaveCount(4);
  await tableMeter.scrollIntoViewIfNeeded();
  await expect(tableMeter).toHaveAttribute('data-in-view', 'true');
  await expect(tableMeter.locator('.meter__fill')).toHaveCSS(
    'animation-name',
    'storage-meter-fill',
  );
  await expect(databaseDigits).toHaveAttribute('data-in-view', 'true');
  await expect(databaseDigits.locator('.storage-digit-glyph').first()).toHaveCSS(
    'animation-name',
    /storage-digit-exit/,
  );
  await expect(databaseDigits.locator('.storage-digit').first()).toHaveCSS('overflow', 'clip');

  await database.getByRole('button', { name: /插件占用/ }).click();
  const plugins = database.getByRole('table', { name: '插件数据库占用' });
  await expect(plugins.getByRole('row', { name: '笔记 0.51 MB', exact: true })).toBeVisible();
  await expect(plugins.getByRole('row', { name: '碎片笔记 <0.01 MB', exact: true })).toBeVisible();
  await expect(database.getByText(/插件占用合计各自的表和索引/)).toHaveCount(0);

  await page.setViewportSize({ width: 1440, height: 1000 });
  await group.getByRole('heading', { name: '存储分析' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: '.test-runtime/ui/storage-1440.png', animations: 'disabled' });

  const local = page.getByRole('region', { name: '本地存储', exact: true });
  await expect(local.locator('.setting-row')).toHaveCount(3);
  await expect(local.getByRole('button', { name: '更改目录' })).toBeVisible();
  await expect(local.getByRole('button', { name: '重置数据' })).toBeVisible();
  await expect(local.getByText('C:\\Islune\\data', { exact: true })).toBeVisible();
  await local.getByRole('button', { name: '打开目录' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-opened-data-directory', 'true');

  await page.setViewportSize({ width: 780, height: 650 });
  const overviewDigits = analysis.locator('.storage-rolling-size');
  await expect(overviewDigits.locator('.storage-digit-glyph')).toHaveCount(3);
  await expect(databaseDigits.locator('.storage-digit-glyph')).toHaveCount(3);
  for (const size of [overviewDigits, databaseDigits]) {
    await size.evaluate((element) => {
      element.addEventListener('animationstart', (event) => {
        if (event.animationName !== 'storage-digit-settle') return;
        const glyph = event.target as HTMLElement;
        element.dataset.rolls = (element.dataset.rolls ?? '') + glyph.textContent;
      });
    });
  }
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveAccessibleName('正在刷新');
  await expect(refresh.locator('svg')).toHaveCount(1);
  await expect(refresh.locator('svg')).toHaveCSS('animation-name', 'spin');
  await refresh.locator('svg').evaluate((icon) => icon.getAnimations()[0].pause());
  const tryRepeatedRefresh = () =>
    refresh.evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
  await tryRepeatedRefresh();
  await expect(page.locator('html')).toHaveAttribute('data-storage-calculations', '2');
  await expect(analysis.locator('.storage-overview-total .sr-only')).toHaveText('4.00 MB');
  await finishCalculation();
  await expect(cacheSlice).toHaveCount(0);
  await expect(analysis.locator('.storage-overview-total .sr-only')).toHaveText('1.00 MB');
  await expect(analysis.getByRole('list', { name: '目录空间占比' })).toContainText('100%');
  expect(
    await databaseSlice.evaluate((slice: SVGGeometryElement) =>
      [new DOMPoint(56, 12), new DOMPoint(56, 100)].every((point) => slice.isPointInStroke(point)),
    ),
  ).toBe(true);
  await expect(overviewDigits).toHaveAttribute('data-rolls', '1');
  await expect(overviewDigits.locator('.storage-digit-glyph')).toHaveCount(3);
  await expect(overviewDigits).toHaveAttribute('data-rolls', '1');
  await expect(databaseDigits).not.toHaveAttribute('data-rolls');
  await expect(refresh).toBeDisabled();
  await tryRepeatedRefresh();
  await expect(page.locator('html')).toHaveAttribute('data-storage-calculations', '2');
  await refresh.locator('svg').evaluate((icon) => icon.getAnimations()[0].play());
  await expect(refresh).toBeEnabled();
  await expect(refresh.locator('svg')).toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await refresh.click();
  await expect(page.locator('html')).toHaveAttribute('data-storage-calculations', '3');
  await expect(refresh).toBeDisabled();
  await expect(refresh.locator('svg')).toHaveCSS('animation-name', 'none');
  await finishCalculation();
  await expect(refresh).toBeEnabled();
  await expect(sweep).toHaveCSS('animation-name', 'none');
  await expect(analysis.locator('.storage-digit-glyph').first()).toHaveCSS(
    'animation-name',
    'none',
  );
  await expect(tableMeter.locator('.meter__fill')).toHaveCSS('animation-name', 'none');
  const logLegend = analysis.locator('.storage-legend [data-category="logs"]');
  const logSlice = analysis.locator('.storage-donut-slice[data-category="logs"]');
  await expect(logLegend).toContainText('< 0.1%');
  await logLegend.hover();
  await expect(logSlice).toHaveCSS('opacity', '1');
  await expect(databaseSlice).toHaveCSS('opacity', '0.24');
  const logBounds = await logSlice.evaluate((slice: SVGGraphicsElement) => {
    const { x, y, width, height } = slice.getBBox();
    return { x, y, width, height };
  });
  expect(logBounds.x + logBounds.width).toBeCloseTo(56, 2);
  expect(logBounds.y).toBeCloseTo(3.5, 2);
  expect(logBounds.width).toBeGreaterThan(3);
  expect(logBounds.width).toBeLessThan(3.5);
  expect(logBounds.height).toBeCloseTo(17, 0);
  await analysis.getByRole('heading', { name: '总体存储' }).hover();
  const updatedRing = (await analysis.locator('.storage-donut').boundingBox())!;
  await page.mouse.move(
    updatedRing.x + (55 / 112) * updatedRing.width,
    updatedRing.y + (12 / 112) * updatedRing.height,
  );
  await expect(logLegend).toHaveAttribute('data-active', '');
  expect(await analysis.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
  await page.screenshot({ path: '.test-runtime/ui/storage-780.png', animations: 'disabled' });
});
