import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPluginUI } from '../../../packages/plugin-cli/src/ui-build.mjs';
import { observeMenuOpening, menuBlurDifference, menuSeamDifference } from '../menu-optics.mjs';
import {
  observeNavigationPresses,
  finishNavigationPresses,
  navigationPressIssues,
  observeNavigationDrag,
  finishNavigationDrag,
  navigationRecoveryIssues,
} from '../navigation-motion.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
let directory: string;
test.beforeAll(async () => {
  directory = await mkdtemp(join(root, '.test-runtime/notes-editor-'));
  await mkdir(join(directory, 'src'));
  // The fixture's imports are rooted in tests/e2e/fixtures, so resolve its
  // entry through a local import instead of moving the source code itself.
  await writeFile(
    join(directory, 'src/ui.tsx'),
    `import ${JSON.stringify(join(root, 'tests/e2e/fixtures/notes-editor.tsx').replaceAll('\\', '/'))};`,
  );
  await buildPluginUI(directory, { entrypoints: { ui: 'ui/index.html' } });
  await writeFile(
    join(directory, 'ui/index.html'),
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="./plugin-ui.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="./plugin-ui.js"></script></body></html>',
  );
});
test.beforeEach(async ({ page }) => {
  page.on('console', (message) => {
    if (message.type() === 'error') console.log(message.text());
  });
  await page.route('**/__notes_editor__/**', async (route) => {
    const path = resolve(
      directory,
      'ui',
      new URL(route.request().url()).pathname.slice('/__notes_editor__/'.length),
    );
    if (!path.startsWith(resolve(directory, 'ui') + sep)) return route.abort();
    await route.fulfill({
      body: await readFile(path),
      contentType: path.endsWith('.js')
        ? 'text/javascript'
        : path.endsWith('.css')
          ? 'text/css'
          : 'text/html',
    });
  });
  await page.goto('/__notes_editor__/index.html');
});
test('glass navigation previews a captured drag and commits the outline only on release', async ({
  page,
}) => {
  const editor = page.locator('.notes-editor .tiptap');
  await editor.waitFor();
  await editor.evaluate((element) => {
    const heading = (id: string, level: number, text: string) => ({
      type: 'heading',
      attrs: { blockId: id, level },
      content: [{ type: 'text', text }],
    });
    (element as any).editor.commands.setContent({
      type: 'doc',
      content: [
        heading('install', 1, '安装 PyCharm'),
        heading('script', 2, '安装脚本'),
        ...Array.from({ length: 28 }, (_, index) => ({
          type: 'paragraph',
          content: [{ type: 'text', text: `正文段落 ${index}` }],
        })),
        heading('launch', 3, '启动 PyCharm'),
        heading('idea', 1, '安装 IDEA'),
        ...Array.from({ length: 20 }, () => ({
          type: 'paragraph',
          content: [{ type: 'text', text: '后续正文' }],
        })),
      ],
    });
  });
  const directory = page.getByRole('tab', { name: '目录', exact: true });
  const outline = page.getByRole('tab', { name: '大纲', exact: true });
  const control = page.getByRole('tablist', { name: '笔记导航' });
  const from = (await directory.boundingBox())!,
    to = (await outline.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await expect(directory).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: '目录', exact: true })).toBeVisible();
  await expect(page.getByRole('tabpanel', { name: '大纲', exact: true })).toBeHidden();
  await expect(control).toHaveAttribute('data-pressed', 'true');
  const lens = control.locator('.glass-segmented__thumb');
  await expect(lens).toHaveAttribute('data-liquid-glass', 'control');
  await expect(lens).toHaveAttribute('data-glass-renderer', 'refractive');
  await expect(lens).toHaveCSS('backdrop-filter', /url\(/);
  await expect(control.locator('.control-lens-scene')).toHaveCount(0);
  await expect(control.locator('.glass-segmented__labels')).toHaveCount(1);
  await expect(control.locator('.glass-segmented__surface')).toHaveCSS('opacity', '1');
  await expect
    .poll(() =>
      lens.evaluate((el) => {
        const filter = document.getElementById((el as HTMLElement).dataset.glassFilterId!);
        return filter!.querySelectorAll('feDisplacementMap').length;
      }),
    )
    .toBe(7);
  await page.screenshot({ path: join(root, '.test-runtime/notes-navigation-held.png') });
  await page.mouse.up();
  await expect(outline).toHaveAttribute('aria-selected', 'true');
  const navigation = page.getByRole('navigation', { name: '笔记大纲' });
  await expect(navigation.getByRole('button')).toHaveText([
    '安装 PyCharm',
    '安装脚本',
    '启动 PyCharm',
    '安装 IDEA',
  ]);
  await expect(page.getByRole('button', { name: '新建分组', exact: true })).toBeHidden();
  const launch = navigation.getByRole('button', { name: '启动 PyCharm', exact: true });
  await expect(launch).toHaveCSS('padding-left', '63px');
  await launch.click();
  await expect
    .poll(() => page.locator('.notes-main').evaluate((el) => el.scrollTop))
    .toBeGreaterThan(300);
  await expect(launch).toHaveAttribute('aria-current', 'location');
  await page.locator('.notes-main').evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(
    navigation.getByRole('button', { name: '安装 PyCharm', exact: true }),
  ).toHaveAttribute('aria-current', 'location');
  await editor.evaluate((element) => {
    const current = (element as any).editor;
    const json = current.getJSON();
    json.content[0].content[0].text = '安装 Python';
    current.commands.setContent(json);
  });
  await expect(navigation.getByRole('button', { name: '安装 Python', exact: true })).toBeVisible();
  await page.screenshot({ path: join(root, '.test-runtime/notes-outline.png') });
  await page.setViewportSize({ width: 540, height: 800 });
  expect(
    await page
      .locator('.notes-sidebar')
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await page.screenshot({ path: join(root, '.test-runtime/notes-outline-narrow.png') });
  await editor.evaluate((element) => {
    const current = (element as any).editor;
    const json = current.getJSON();
    const lastHeading = json.content.findIndex((node: any) => node.attrs?.blockId === 'idea');
    json.content = json.content.slice(0, lastHeading + 1);
    current.commands.setContent(json);
  });
  const lastChapter = navigation.getByRole('button', { name: '安装 IDEA', exact: true });
  await lastChapter.click();
  await expect(lastChapter).toHaveAttribute('aria-current', 'location');
  await expect
    .poll(() =>
      page
        .locator('.notes-main')
        .evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop),
    )
    .toBeLessThan(2);
  await expect(lastChapter).toHaveAttribute('aria-current', 'location');
  await directory.click();
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeVisible();
});

test('glass navigation cancels interrupted gestures and supports keyboard and reduced effects', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => document.documentElement.classList.add('reduce-transparency'));
  const directory = page.getByRole('tab', { name: '目录', exact: true });
  const outline = page.getByRole('tab', { name: '大纲', exact: true });
  const control = page.getByRole('tablist', { name: '笔记导航' });
  const point = (await outline.boundingBox())!;
  await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
  await page.mouse.down();
  await expect(control).toHaveAttribute('data-pressed', 'true');
  expect(
    await control.locator('.glass-segmented__surface').evaluate((element) => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
      return [matrix.a, matrix.d, matrix.f];
    }),
  ).toEqual([1, 1, 0]);
  await expect(control.locator('.glass-segmented__thumb')).toHaveAttribute(
    'data-glass-renderer',
    'frosted',
  );
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(directory).toHaveAttribute('aria-selected', 'true');
  await page.mouse.down();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.up();
  await expect(directory).toHaveAttribute('aria-selected', 'true');
  await directory.focus();
  await page.keyboard.press('ArrowRight');
  await expect(outline).toBeFocused();
  await expect(outline).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('navigation', { name: '笔记大纲' })).toContainText(
    '为段落设置标题后',
  );
  await page.keyboard.press('Home');
  await expect(directory).toBeFocused();
  await expect(directory).toHaveAttribute('aria-selected', 'true');
});

test('navigation lens stays on its rail and refracts the reference scene', async ({ page }) => {
  await page.goto('/__notes_editor__/index.html?glass-reference');
  const control = page.getByRole('tablist', { name: '参考导航' });
  const scene = page.locator('.glass-reference-scene');
  const bounds = (await control.boundingBox())!;
  const first = (await control.getByRole('tab', { name: 'Tab 1' }).boundingBox())!;
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await page.mouse.down();
  await expect
    .poll(() =>
      control
        .locator('.glass-segmented__thumb')
        .evaluate((el) => Number(getComputedStyle(el).opacity)),
    )
    .toBeGreaterThan(0.99);
  const surface = control.locator('.glass-segmented__surface');
  const readPosition = () =>
    surface.evaluate((el) => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      const rect = el.getBoundingClientRect();
      return { x: matrix.e, y: matrix.f, centerY: rect.top + rect.height / 2 };
    });
  const centerY = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height + 90, { steps: 8 });
  expect((await readPosition()).centerY).toBeCloseTo(centerY, 1);
  expect((await readPosition()).y).toBe(0);
  expect(await control.boundingBox()).toEqual(bounds);
  await page.mouse.move(bounds.x - 100, centerY, { steps: 8 });
  await expect.poll(async () => Math.abs((await readPosition()).x)).toBeLessThan(0.1);
  await page.mouse.move(bounds.x + bounds.width + 100, centerY, { steps: 8 });
  await expect
    .poll(async () => Math.abs((await readPosition()).x - ((bounds.width - 8) * 2) / 3))
    .toBeLessThan(0.1);
  await page.mouse.move(bounds.x + bounds.width / 2, centerY, { steps: 12 });
  await expect(page.locator('output')).toHaveText('one');
  await expect
    .poll(async () => Math.abs((await readPosition()).x - (bounds.width - 8) / 3))
    .toBeLessThan(0.1);
  const refracted = await scene.screenshot({
    path: join(root, '.test-runtime/navigation-reference-held.png'),
  });
  const thumb = control.locator('.glass-segmented__thumb');
  const filtered = await thumb.evaluate((el) => getComputedStyle(el).backdropFilter);
  expect(filtered).toContain('url(');
  await thumb.evaluate((element) => {
    (element as HTMLElement).style.setProperty('backdrop-filter', 'none', 'important');
    (element as HTMLElement).style.setProperty('-webkit-backdrop-filter', 'none', 'important');
  });
  const plain = await scene.screenshot();
  const opticalDifference = await page.evaluate(
    async ({ a, b }) => {
      const decode = async (source: string) => {
        const bitmap = await createImageBitmap(
          new Blob([Uint8Array.from(atob(source), (c) => c.charCodeAt(0))], { type: 'image/png' }),
        );
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        return context.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      const first = await decode(a),
        second = await decode(b);
      let difference = 0;
      for (let i = 0; i < first.length; i += 4)
        for (let c = 0; c < 3; c++) difference += Math.abs(first[i + c] - second[i + c]);
      return difference / ((first.length / 4) * 3);
    },
    { a: refracted.toString('base64'), b: plain.toString('base64') },
  );
  expect(opticalDifference).toBeGreaterThan(0.5);
  await thumb.evaluate((element) => {
    (element as HTMLElement).style.removeProperty('backdrop-filter');
    (element as HTMLElement).style.removeProperty('-webkit-backdrop-filter');
  });
  await page.mouse.up();
  await expect(page.locator('output')).toHaveText('two');
  await expect
    .poll(() => thumb.evaluate((el) => Number(getComputedStyle(el).opacity)))
    .toBeLessThan(0.01);
  await scene.screenshot({ path: join(root, '.test-runtime/navigation-reference-rest.png') });
});

test('navigation stretches with drag velocity and settles without a reverse jolt', async ({
  page,
}) => {
  const nav = page.getByRole('tablist', { name: '笔记导航' });
  const first = (await nav.getByRole('tab', { name: '目录', exact: true }).boundingBox())!;
  const second = (await nav.getByRole('tab', { name: '大纲', exact: true }).boundingBox())!;
  const thumb = nav.locator('.glass-segmented__thumb');
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await page.mouse.down();
  const scaleX = () =>
    thumb.evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
  await expect
    .poll(() =>
      thumb.evaluate((el) => {
        const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
        return Math.max(Math.abs(matrix.a - 1.5), Math.abs(matrix.d - 1.5));
      }),
    )
    .toBeLessThan(0.000001);
  const rail = (await nav.boundingBox())!;
  await expect
    .poll(async () => (await thumb.boundingBox())!.height - rail.height)
    .toBeGreaterThan(4);
  const expanded = (await thumb.boundingBox())!;
  expect(expanded.y).toBeLessThan(rail.y - 2);
  expect(expanded.y + expanded.height).toBeGreaterThan(rail.y + rail.height + 2);
  await expect(nav.locator('.glass-segmented__indicator')).toHaveCSS('opacity', '0');
  await expect(thumb).toHaveCSS('box-shadow', 'none');
  const readX = () =>
    nav
      .locator('.glass-segmented__surface')
      .evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).e);
  // A fast pointer step must leave a visible spring gap, then catch up while
  // held. Measuring position rules out a purely decorative scale animation.
  await page.evaluate(() => {
    (window as any).navStopCapture = new Promise<{ x: number; sx: number; sy: number }[]>(
      (resolve) => {
        const surface = document.querySelector('.glass-segmented__surface')!;
        const thumb = document.querySelector('.glass-segmented__thumb')!;
        const positions: { x: number; sx: number; sy: number }[] = [],
          until = performance.now() + 900;
        const read = () => {
          const shape = new DOMMatrixReadOnly(getComputedStyle(thumb).transform);
          positions.push({
            x: new DOMMatrixReadOnly(getComputedStyle(surface).transform).e,
            sx: shape.a,
            sy: shape.d,
          });
          if (performance.now() < until) requestAnimationFrame(read);
          else resolve(positions);
        };
        requestAnimationFrame(read);
      },
    );
  });
  await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2);
  expect(await readX()).toBeLessThan(first.width - 2);
  const stopping = await page.evaluate(
    () => (window as any).navStopCapture as Promise<{ x: number; sx: number; sy: number }[]>,
  );
  expect(
    Math.max(...stopping.map((frame) => frame.x)),
    'position does not rebound past the stop',
  ).toBeLessThanOrEqual(first.width + 0.01);
  expect(
    Math.min(...stopping.map((frame) => frame.sx)),
    'horizontal stretch does not reverse into a squash',
  ).toBeGreaterThanOrEqual(1.495);
  expect(
    Math.max(...stopping.map((frame) => frame.sy)),
    'vertical compression does not rebound into a stretch',
  ).toBeLessThanOrEqual(1.505);
  await expect.poll(async () => Math.abs((await readX()) - first.width)).toBeLessThan(0.1);
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await expect.poll(async () => Math.abs(await readX())).toBeLessThan(0.1);
  await expect.poll(async () => Math.abs((await scaleX()) - 1.5)).toBeLessThan(0.02);
  for (const destination of [second, first]) {
    await page.evaluate(() => {
      const thumb = document.querySelector('.glass-segmented__thumb')!;
      (window as any).navShapeCapture = new Promise<number[]>((resolve) => {
        const values: number[] = [],
          until = performance.now() + 350;
        const read = () => {
          values.push(new DOMMatrixReadOnly(getComputedStyle(thumb).transform).a);
          if (performance.now() < until) requestAnimationFrame(read);
          else resolve(values);
        };
        requestAnimationFrame(read);
      });
    });
    await page.mouse.move(
      destination.x + destination.width / 2,
      destination.y + destination.height / 2,
      { steps: 4 },
    );
    const values = await page.evaluate(() => (window as any).navShapeCapture as Promise<number[]>);
    expect(Math.max(...values)).toBeGreaterThan(1.53);
    expect(Math.max(...values)).toBeLessThan(1.67);
    await expect.poll(async () => Math.abs((await scaleX()) - 1.5)).toBeLessThan(0.02);
  }
  await page.screenshot({ path: join(root, '.test-runtime/navigation-single-clear-lens.png') });
  await page.mouse.up();
});

test.describe('navigation optical stability', () => {
  test.use({ deviceScaleFactor: 1.25 });
  test('navigation follows a continuous drag with perceptible bounded damping', async ({
    page,
  }) => {
    const nav = page.getByRole('tablist', { name: '笔记导航' });
    const tab = (await nav.getByRole('tab', { name: '目录', exact: true }).boundingBox())!;
    const px = tab.x + tab.width / 2,
      py = tab.y + tab.height / 2;
    await page.mouse.move(px, py);
    await page.mouse.down();
    await page.waitForTimeout(400);
    await page.evaluate(observeNavigationDrag);
    for (let step = 1; step <= 20; step++) {
      await page.mouse.move(px + (tab.width * 0.8 * step) / 20, py);
      await page.waitForTimeout(25);
    }
    const capture = await page.evaluate(finishNavigationDrag);
    // Match displayed positions to when the pointer crossed them. An uneven
    // event interval must not masquerade as extra damping in this check.
    const delays = capture.frames
      .filter((frame) => frame.t <= capture.lastMove && frame.t >= capture.lastMove - 150)
      .flatMap((frame) => {
        const next = capture.moves.findIndex((move) => move.pointerX >= px + frame.x);
        if (next <= 0) return [];
        const before = capture.moves[next - 1],
          after = capture.moves[next];
        const crossed =
          before.t +
          ((px + frame.x - before.pointerX) / (after.pointerX - before.pointerX)) *
            (after.t - before.t);
        return [(frame.t - crossed) / 1000];
      })
      .sort((a, b) => a - b);
    expect(delays.length).toBeGreaterThanOrEqual(5);
    const delay = delays[Math.floor(delays.length / 2)];
    expect(delay, 'The glass visibly follows behind a steady pointer').toBeGreaterThan(0.09);
    expect(delay, 'Damping stays responsive').toBeLessThan(0.15);
    await page.mouse.up();
  });
  test('a short click shows a moving glass lens before committing its destination', async ({
    page,
  }) => {
    const nav = page.getByRole('tablist', { name: '笔记导航' });
    const tab = (await nav.getByRole('tab', { name: '大纲', exact: true }).boundingBox())!;
    await page.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
    await page.evaluate(observeNavigationDrag);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(700);
    const capture = await page.evaluate(finishNavigationDrag);
    await writeFile(
      join(root, '.test-runtime/navigation-click-travel.json'),
      JSON.stringify(capture),
    );
    const travelling = capture.frames.filter(
      (frame) => frame.pressure > 0.4 && frame.x > tab.width * 0.1 && frame.x < tab.width * 0.9,
    );
    expect(
      travelling.length,
      'A quick tap must visibly carry the glass across the rail',
    ).toBeGreaterThanOrEqual(4);
    expect(
      capture.frames.filter((frame) => frame.selected === 1 && frame.x < tab.width - 0.5),
      'Commit only when the glass has arrived',
    ).toHaveLength(0);
    expect(
      Math.max(...capture.frames.map((frame) => frame.sx)),
      'A click expands the glass without pretending to be a fast drag',
    ).toBeLessThanOrEqual(1.50002);
    await expect(nav.getByRole('tab', { name: '大纲', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
  test('click travel can be reversed without committing an interrupted destination', async ({
    page,
  }) => {
    const nav = page.getByRole('tablist', { name: '笔记导航' });
    await nav.getByRole('tab', { name: '大纲', exact: true }).click();
    await page.waitForTimeout(40);
    await nav.getByRole('tab', { name: '目录', exact: true }).click();
    await page.waitForTimeout(40);
    await nav.getByRole('tab', { name: '大纲', exact: true }).click();
    await expect(nav.getByRole('tab', { name: '大纲', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect
      .poll(() =>
        nav
          .locator('.glass-segmented__surface')
          .evaluate((el) =>
            Math.abs(
              new DOMMatrixReadOnly(getComputedStyle(el).transform).e -
                (el as HTMLElement).offsetWidth,
            ),
          ),
      )
      .toBeLessThan(0.01);
    await expect
      .poll(() =>
        nav
          .locator('.glass-segmented__thumb')
          .evaluate((el) => Number(getComputedStyle(el).opacity)),
      )
      .toBe(0);
  });
  test('pending click travel respects cancellation, keyboard focus and reduced motion', async ({
    page,
  }) => {
    const nav = page.getByRole('tablist', { name: '笔记导航' });
    const directory = nav.getByRole('tab', { name: '目录', exact: true });
    const outline = nav.getByRole('tab', { name: '大纲', exact: true });
    await outline.click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    await expect(directory).toHaveAttribute('aria-selected', 'true');
    await outline.click();
    await page.keyboard.press('ArrowLeft');
    await expect(directory).toBeFocused();
    await page.waitForTimeout(500);
    await expect(directory).toHaveAttribute('aria-selected', 'true');
    await outline.click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(outline).toHaveAttribute('aria-selected', 'true');
    await expect(nav.locator('.glass-segmented__thumb')).toHaveCSS('opacity', '0');
  });
  for (const distance of [0.6, 1])
    test(`navigation recovers its stretch over ${distance} segments without a delayed second phase`, async ({
      page,
    }) => {
      const nav = page.getByRole('tablist', { name: '笔记导航' });
      const tab = (await nav.getByRole('tab', { name: '目录', exact: true }).boundingBox())!;
      const px = tab.x + tab.width / 2,
        py = tab.y + tab.height / 2;
      await page.mouse.move(px, py);
      await page.mouse.down();
      await expect
        .poll(() =>
          nav
            .locator('.glass-segmented__thumb')
            .evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a),
        )
        .toBe(1.5);
      await page.evaluate(observeNavigationDrag);
      await page.mouse.move(px + tab.width * distance, py, { steps: 5 });
      await page.waitForTimeout(700);
      const capture = await page.evaluate(finishNavigationDrag);
      await writeFile(
        join(root, '.test-runtime/navigation-recovery-timing.json'),
        JSON.stringify(capture),
      );
      expect(navigationRecoveryIssues(capture)).toEqual([]);
      await page.mouse.up();
    });
  test('navigation press and interrupted release never recoil', async ({ page }) => {
    const nav = page.getByRole('tablist', { name: '笔记导航' });
    await nav.getByRole('tab', { name: '目录', exact: true }).hover();
    await page.evaluate(observeNavigationPresses);
    for (const releasePause of [45, 150, 700]) {
      await page.mouse.down();
      await page.waitForTimeout(700);
      await page.mouse.up();
      await page.waitForTimeout(releasePause);
    }
    const capture = await page.evaluate(finishNavigationPresses);
    await writeFile(
      join(root, '.test-runtime/navigation-press-cycles.json'),
      JSON.stringify(capture),
    );
    expect(navigationPressIssues(capture)).toEqual([]);
  });
  test('navigation stays visually steady under pointer jitter before and after dragging', async ({
    page,
  }) => {
    const nav = page.getByRole('tablist', { name: '笔记导航' });
    const tab = (await nav.getByRole('tab', { name: '大纲', exact: true }).boundingBox())!;
    const first = (await nav.getByRole('tab', { name: '目录', exact: true }).boundingBox())!;
    const thumb = nav.locator('.glass-segmented__thumb');
    const px = tab.x + tab.width / 2,
      py = tab.y + tab.height / 2;
    await page.mouse.move(px, py);
    await page.mouse.down();
    const settle = async () => {
      await expect
        .poll(() =>
          thumb.evaluate((el) => {
            const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
            return Math.max(Math.abs(matrix.a - 1.5), Math.abs(matrix.d - 1.5));
          }),
        )
        .toBeLessThan(0.000001);
      await expect
        .poll(() =>
          nav
            .locator('.glass-segmented__surface')
            .evaluate((el) =>
              Math.abs(
                new DOMMatrixReadOnly(getComputedStyle(el).transform).e -
                  (el as HTMLElement).offsetWidth,
              ),
            ),
        )
        .toBeLessThan(0.0001);
    };
    const box = (await nav.boundingBox())!;
    const clip = {
      x: Math.floor(box.x - 14),
      y: Math.floor(box.y - 14),
      width: Math.ceil(box.width + 28),
      height: Math.ceil(box.height + 28),
    };
    for (const phase of ['grab', 'after-drag']) {
      if (phase === 'after-drag') {
        await page.mouse.move(first.x + first.width / 2, py, { steps: 8 });
        await page.mouse.move(px, py, { steps: 8 });
      }
      await settle();
      const samples = [(await page.screenshot({ clip })).toString('base64')];
      for (const dx of [-0.2, 0, 0.2, 0, -0.2, 0, 0.2, 0]) {
        await page.mouse.move(px + dx, py);
        samples.push((await page.screenshot({ clip })).toString('base64'));
      }
      const worstFrame = await page.evaluate(async (sources) => {
        const frames = await Promise.all(
          sources.map(async (source) => {
            const bitmap = await createImageBitmap(
              new Blob([Uint8Array.from(atob(source), (c) => c.charCodeAt(0))], {
                type: 'image/png',
              }),
            );
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(bitmap, 0, 0);
            bitmap.close();
            return context.getImageData(0, 0, canvas.width, canvas.height).data;
          }),
        );
        return Math.max(
          ...frames.slice(1).map((frame) => {
            let flashes = 0;
            for (let i = 0; i < frame.length; i += 4) {
              if (Math.max(...[0, 1, 2].map((c) => Math.abs(frame[i + c] - frames[0][i + c]))) > 8)
                flashes++;
            }
            return flashes;
          }),
        );
      }, samples);
      expect(worstFrame, `${phase}: minor jitter must not flash the lens`).toBeLessThanOrEqual(2);
    }
    await expect(nav).toHaveAttribute('data-pressed', 'true');
    await page.mouse.up();
    await expect(nav.getByRole('tab', { name: '大纲', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });
});

test('navigation bends the actual label at its edge while keeping its center sharp', async ({
  page,
}) => {
  const nav = page.getByRole('tablist', { name: '笔记导航' });
  const first = (await nav.getByRole('tab', { name: '目录', exact: true }).boundingBox())!;
  const px = first.x + first.width / 2,
    py = first.y + first.height / 2;
  const box = (await nav.boundingBox())!;
  const clip = {
    x: Math.floor(box.x - 14),
    y: Math.floor(box.y - 14),
    width: Math.ceil(box.width + 28),
    height: Math.ceil(box.height + 28),
  };
  const thumb = nav.locator('.glass-segmented__thumb');
  await page.mouse.move(px, py);
  await page.mouse.down();
  const settle = async () => {
    await expect
      .poll(() =>
        thumb.evaluate((el) => {
          const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
          return Math.max(Math.abs(matrix.a - 1.5), Math.abs(matrix.d - 1.5));
        }),
      )
      .toBeLessThan(0.000001);
  };
  for (const position of ['center', 'edge']) {
    if (position === 'edge') {
      await page.mouse.move(px + first.width / 2, py, { steps: 8 });
      await expect
        .poll(() =>
          nav
            .locator('.glass-segmented__surface')
            .evaluate((el) =>
              Math.abs(
                new DOMMatrixReadOnly(getComputedStyle(el).transform).e -
                  (el as HTMLElement).offsetWidth / 2,
              ),
            ),
        )
        .toBeLessThan(0.0001);
    }
    await settle();
    const roi = await nav
      .locator('.glass-segmented__labels > span')
      .first()
      .evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const r = range.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      });
    const bent = await page.screenshot({ clip });
    const scales = await thumb.evaluate((el) => {
      const filter = document.getElementById((el as HTMLElement).dataset.glassFilterId!)!;
      return [...filter.querySelectorAll('feDisplacementMap')].map((map) => {
        const scale = map.getAttribute('scale')!;
        map.setAttribute('scale', '0');
        return scale;
      });
    });
    const straight = await page.screenshot({ clip });
    const changedGlyphPixels = await page.evaluate(
      async ({ a, b, roi, clip }) => {
        const decode = async (source: string) => {
          const bitmap = await createImageBitmap(
            new Blob([Uint8Array.from(atob(source), (c) => c.charCodeAt(0))], {
              type: 'image/png',
            }),
          );
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const c = canvas.getContext('2d')!;
          c.drawImage(bitmap, 0, 0);
          bitmap.close();
          return c.getImageData(0, 0, canvas.width, canvas.height);
        };
        const first = await decode(a),
          second = await decode(b);
        let changed = 0;
        const ratio = first.width / clip.width;
        for (
          let y = Math.ceil((roi.y - clip.y) * ratio);
          y < Math.floor((roi.y + roi.height - clip.y) * ratio);
          y++
        )
          for (
            let x = Math.ceil((roi.x - clip.x) * ratio);
            x < Math.floor((roi.x + roi.width - clip.x) * ratio);
            x++
          ) {
            const i = (y * first.width + x) * 4;
            const blue =
              first.data[i + 2] - first.data[i] > 70 || second.data[i + 2] - second.data[i] > 70;
            if (
              blue &&
              Math.max(...[0, 1, 2].map((c) => Math.abs(first.data[i + c] - second.data[i + c]))) >
                16
            )
              changed++;
          }
        return changed;
      },
      { a: bent.toString('base64'), b: straight.toString('base64'), roi, clip },
    );
    if (position === 'center')
      expect(changedGlyphPixels, 'flat center preserves the original glyph').toBe(0);
    else expect(changedGlyphPixels, 'rim must displace the actual glyph').toBeGreaterThan(8);
    await thumb.evaluate((el, scales) => {
      document
        .getElementById((el as HTMLElement).dataset.glassFilterId!)!
        .querySelectorAll('feDisplacementMap')
        .forEach((map, i) => map.setAttribute('scale', scales[i]));
    }, scales);
    if (position === 'edge')
      await page.screenshot({
        path: join(root, '.test-runtime/navigation-actual-text-refraction.png'),
        clip,
      });
  }
  await page.mouse.up();
});

for (const background of ['white', 'reference']) {
  test(`navigation visibly disperses its ${background} scene through the shared lens`, async ({
    page,
  }) => {
    if (background === 'reference') await page.goto('/__notes_editor__/index.html?glass-reference');
    const nav = page.getByRole('tablist', {
      name: background === 'white' ? '笔记导航' : '参考导航',
    });
    const first = (await nav
      .getByRole('tab', { name: background === 'white' ? '目录' : 'Tab 2', exact: true })
      .boundingBox())!;
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
    await page.mouse.down();
    if (background === 'white') {
      await page.mouse.move(first.x + first.width, first.y + first.height / 2, { steps: 8 });
      await expect
        .poll(() =>
          nav
            .locator('.glass-segmented__surface')
            .evaluate((el) =>
              Math.abs(
                new DOMMatrixReadOnly(getComputedStyle(el).transform).e -
                  (el as HTMLElement).offsetWidth / 2,
              ),
            ),
        )
        .toBeLessThan(0.0001);
    }
    const thumb = nav.locator('.glass-segmented__thumb');
    await expect
      .poll(() =>
        nav.evaluate((el) => Number(getComputedStyle(el).getPropertyValue('--control-press'))),
      )
      .toBeGreaterThan(0.999);
    await expect
      .poll(() =>
        thumb.evaluate((el) => {
          const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
          return Math.max(Math.abs(matrix.a - 1.5), Math.abs(matrix.d - 1.5));
        }),
      )
      .toBeLessThan(0.0005);
    const capture = () =>
      page.screenshot({
        clip: {
          x: first.x - 20,
          y: first.y - 16,
          width: first.width * 1.5 + 36,
          height: first.height * 1.5 + 30,
        },
      });
    const chromatic = await capture();
    await writeFile(join(root, `.test-runtime/navigation-${background}-rim.png`), chromatic);
    const original = await thumb.evaluate((el) => {
      const filter = document.getElementById((el as HTMLElement).dataset.glassFilterId!)!;
      const images = [...filter.querySelectorAll('feImage')];
      const hrefs = images.map((image) => image.getAttribute('href')!);
      images.forEach((image) => image.setAttribute('href', hrefs[3]));
      return hrefs;
    });
    const neutral = await capture();
    const coloredPixels = await page.evaluate(
      async ({ a, b }) => {
        const pixels = async (source: string) => {
          const bitmap = await createImageBitmap(
            new Blob([Uint8Array.from(atob(source), (c) => c.charCodeAt(0))], {
              type: 'image/png',
            }),
          );
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const context = canvas.getContext('2d')!;
          context.drawImage(bitmap, 0, 0);
          bitmap.close();
          return context.getImageData(0, 0, canvas.width, canvas.height).data;
        };
        const first = await pixels(a),
          second = await pixels(b);
        let count = 0;
        for (let i = 0; i < first.length; i += 4) {
          const rgb = [first[i], first[i + 1], first[i + 2]],
            flat = [second[i], second[i + 1], second[i + 2]];
          const difference = rgb.map((value, channel) => value - flat[channel]);
          // Dispersion changes channels by different amounts; a neutral
          // brightness change is not evidence of wavelength separation.
          if (Math.max(...difference) - Math.min(...difference) > 5) count++;
        }
        return count;
      },
      { a: chromatic.toString('base64'), b: neutral.toString('base64') },
    );
    expect(coloredPixels).toBeGreaterThan(12);
    await thumb.evaluate((el, hrefs) => {
      const images = document
        .getElementById((el as HTMLElement).dataset.glassFilterId!)!
        .querySelectorAll('feImage');
      images.forEach((image, index) => image.setAttribute('href', hrefs[index]));
    }, original);
    await page.mouse.up();
  });
}

test('tree, paragraph bookmarks and independent scrolling render', async ({ page }) => {
  await expect(page.locator('.note-block-marker')).toHaveCount(2);
  await expect(page.getByRole('button', { name: '段落格式：¶' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '全部折叠', exact: true }).click();
  await page.getByRole('button', { name: '定位当前笔记' }).click();
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeVisible();
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  await page.getByRole('menuitem', { name: '添加书签', exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: '段落书签' })
      .getByRole('button', { name: '第一段可以独立设置格式' }),
  ).toBeVisible();
  await expect(page.locator('.floating-menu')).toHaveCount(0);
  await page.screenshot({ path: join(root, '.test-runtime/notes-workspace.png'), fullPage: true });
});

test('history reader groups events, marks differences, restores only body and retains a new event', async ({
  page,
}) => {
  await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
  await expect(reader).toBeVisible();
  await expect(reader.getByText('2 次保存的综合更改')).toBeVisible();
  await expect(reader.locator('[data-history-inline="delete"]')).toContainText('最初');
  await expect(reader.locator('[data-history-inline="add"]')).toContainText('新增之后');
  await reader
    .getByRole('button', { name: /^展开 .*的详细事件/ })
    .first()
    .click();
  await expect(reader.locator('.notes-history-event')).toHaveCount(2);
  await reader.locator('.notes-history-event').first().click();
  await expect(reader.locator('[data-history-inline="delete"]')).toHaveText(['删除', '前']);
  await reader.getByRole('switch', { name: '显示更改' }).uncheck();
  await expect(reader.locator('[data-history-inline]')).toHaveCount(0);
  await expect(reader.getByRole('document', { name: '历史正文预览' })).toContainText(
    '新增之后的正文',
  );
  await reader.getByRole('button', { name: '还原此历史记录', exact: true }).click();
  await expect(reader.getByRole('button', { name: '已还原', exact: true })).toBeDisabled();
  const stored = await page.evaluate(() => {
    const fixture = (window as any).noteFixture;
    return { document: fixture.documents[0], event: fixture.revisions.at(-1) };
  });
  expect(stored.document.title).toBe('段落编辑验证');
  expect(stored.document.folder_id).toBe('nested');
  expect(stored.event.operation).toBe('restore');
  await page.screenshot({ path: join(root, '.test-runtime/notes-history.png'), fullPage: true });
  await reader.getByRole('button', { name: '返回文档', exact: true }).click();
  await expect(reader).toHaveCount(0);
  await expect(page.locator('.notes-editor .tiptap')).toContainText('新增之后的正文');
  await expect(page.getByRole('button', { name: '查看历史记录', exact: true })).toBeFocused();
});

test('history supports custom time ranges, read-only locked previews and narrow windows', async ({
  page,
}) => {
  await page.getByRole('button', { name: '锁定笔记', exact: true }).click();
  await expect(page.getByRole('button', { name: '解锁笔记', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
  await expect(reader.getByRole('button', { name: '还原此历史记录', exact: true })).toBeDisabled();
  await expect(reader.getByRole('document', { name: '历史正文预览' })).toHaveAttribute(
    'contenteditable',
    'false',
  );
  await reader.getByLabel('历史时间范围').selectOption('custom');
  await reader.getByLabel('历史开始时间').fill('2020-01-02T00:00');
  await reader.getByLabel('历史结束时间').fill('2020-01-01T00:00');
  await reader.getByRole('button', { name: '应用时间范围' }).click();
  await expect(reader.getByRole('alert')).toContainText('开始时间不能晚于结束时间');
  await reader.getByLabel('历史结束时间').fill('2020-01-03T00:00');
  await reader.getByRole('button', { name: '应用时间范围' }).click();
  await expect(reader.getByText('这段时间没有更改记录')).toBeVisible();
  await reader.getByLabel('历史时间范围').selectOption('all');
  await expect(reader.getByRole('document', { name: '历史正文预览' })).toBeVisible();
  await page.setViewportSize({ width: 580, height: 850 });
  await page.screenshot({
    path: join(root, '.test-runtime/notes-history-narrow.png'),
    fullPage: true,
  });
  expect(await reader.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(reader).toHaveCount(0);
});

test('history completes an activity interval across pages before computing its aggregate', async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = (window as any).noteFixture;
    fixture.revisions.splice(0);
    const content = (value: string) => ({
      format: 'islune.note',
      blocks: [
        {
          id: 'first',
          revision: 1,
          type: 'paragraph',
          attrs: {},
          inlines: [{ text: value }],
          children: [],
        },
      ],
    });
    for (let i = 0; i < 211; i++)
      fixture.revisions.push({
        id: `paged-${i}`,
        document_id: 'sample',
        content: content(`修改前 ${i}`),
        result_content: content(`修改后 ${i}`),
        created_at: new Date(Date.now() - i * 1000).toISOString(),
        document_version: 211 - i,
        operation: 'edit',
        summary: { modified: 1 },
      });
  });
  await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
  await expect(reader.getByText('211 次保存的综合更改')).toBeVisible();
  await expect(reader.getByRole('button', { name: '加载更多历史记录' })).toHaveCount(0);
  await expect(reader.getByRole('button', { name: '还原此历史记录', exact: true })).toBeEnabled();
  await expect(reader.locator('[data-history-inline="delete"]')).toHaveText(['前', '21']);
});

test('history expansion is interruptible and follows reduced-motion preferences', async ({
  page,
}) => {
  await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
  await expect(reader.getByText('2 次保存的综合更改')).toBeVisible();
  await page.evaluate(() => {
    const frames: number[] = [];
    (window as any).historyExpansionFrames = frames;
    const trigger = document.querySelector('.notes-history-session-row > .button')!;
    trigger.addEventListener(
      'click',
      () => {
        function sample() {
          frames.push(
            document.querySelector('.notes-history-session-children')?.getBoundingClientRect()
              .height ?? 0,
          );
          if (frames.length < 24) requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      },
      { once: true, capture: true },
    );
  });
  const toggle = reader.getByRole('button', { name: /^展开 .*的详细事件/ }).first();
  await toggle.click();
  await expect
    .poll(() => page.evaluate(() => (window as any).historyExpansionFrames.length))
    .toBe(24);
  const frames = await page.evaluate(() => (window as any).historyExpansionFrames as number[]);
  expect(frames.some((h) => h > 0 && h < frames.at(-1)! - 2)).toBe(true);
  await reader
    .getByRole('button', { name: /^收起 .*的详细事件/ })
    .first()
    .click();
  await reader
    .getByRole('button', { name: /^展开 .*的详细事件/ })
    .first()
    .click();
  await expect(reader.locator('.notes-history-event')).toHaveCount(2);
  await page.evaluate(() => document.documentElement.classList.add('reduce-motion'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await reader
    .getByRole('button', { name: /^收起 .*的详细事件/ })
    .first()
    .click();
  await expect(reader.locator('.notes-history-session-children')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(reader).toHaveCount(0);
});

test('history preserves rich block schemas during list conversion, table deletion and code edits', async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = (window as any).noteFixture;
    const node = (id: string, type: string, text = '', children: any[] = [], attrs = {}) => ({
      id,
      revision: 1,
      type,
      attrs,
      inlines: text ? [{ text, marks: [] }] : [],
      children,
    });
    const item = (id: string, text: string) =>
      node(id, 'listItem', '', [node(`${id}-text`, 'paragraph', text)]);
    const row = (id: string, text: string) =>
      node(id, 'tableRow', '', [
        node(`${id}-cell`, 'tableCell', '', [node(`${id}-text`, 'paragraph', text)], {
          colspan: 1,
          rowspan: 1,
          colwidth: null,
        }),
      ]);
    const before = {
      format: 'islune.note',
      blocks: [
        node('list', 'bulletList', '', [item('li-a', '保留列表项'), item('li-b', '删除列表项')]),
        node('table', 'table', '', [row('row-a', '保留单元格'), row('row-b', '删除单元格')]),
        node('code', 'codeBlock', '旧代码', [], { language: null }),
        node('heading', 'paragraph', '类型转换保留文字'),
      ],
    };
    const after = {
      format: 'islune.note',
      blocks: [
        node('list', 'orderedList', '', [item('li-a', '保留列表项')], { start: 1 }),
        node('table', 'table', '', [row('row-a', '保留单元格')]),
        node('code', 'codeBlock', '新代码', [], { language: null }),
        node('heading', 'heading', '类型转换保留文字', [], { level: 2 }),
      ],
    };
    fixture.revisions.splice(0, fixture.revisions.length, {
      id: 'rich-history',
      document_id: 'sample',
      content: before,
      result_content: after,
      created_at: new Date().toISOString(),
      operation: 'edit',
      document_version: 2,
      summary: { modified: 3, deleted: 6 },
    });
  });
  await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
  const body = reader.getByRole('document', { name: '历史正文预览' });
  await expect(body.locator('ol > li')).toHaveCount(2);
  await expect(body.locator('tr')).toHaveCount(2);
  await expect(body.locator('pre')).toHaveCount(2);
  await expect(body.locator('h2')).toHaveText('类型转换保留文字');
  await expect(body).toContainText('删除单元格');
  await reader.getByRole('switch', { name: '显示更改' }).uncheck();
  await expect(body.locator('ol > li')).toHaveCount(1);
  await expect(body.locator('tr')).toHaveCount(1);
  await expect(body.locator('pre')).toHaveText('新代码');
  await expect(body).not.toContainText('删除单元格');
});

test('only the hovered paragraph shows its Lucide marker and locked notes have none', async ({
  page,
}) => {
  const first = page.locator('.tiptap [data-block-id="first"]');
  const second = page.locator('.tiptap [data-block-id="second"]');
  const firstMarker = page.locator('button[data-note-block="first"]');
  const secondMarker = page.locator('button[data-note-block="second"]');
  await expect(firstMarker).toBeHidden();
  await expect(secondMarker).toBeHidden();
  await first.hover();
  await expect(firstMarker).toBeVisible();
  await expect(firstMarker.locator('svg.lucide-pilcrow')).toHaveCount(1);
  await expect(firstMarker).toHaveText('');
  await expect(secondMarker).toBeHidden();
  // Cross the actual nine-pixel gutter before reaching the control.
  const block = (await first.boundingBox())!;
  const marker = (await firstMarker.boundingBox())!;
  await page.mouse.move(block.x - 4, marker.y + marker.height / 2);
  await expect(firstMarker).toBeVisible();
  await firstMarker.hover();
  await expect(firstMarker).toBeVisible();
  await second.hover();
  await expect(firstMarker).toBeHidden();
  await expect(secondMarker).toBeVisible();
  await page.getByRole('button', { name: '锁定笔记', exact: true }).click();
  await first.hover();
  await expect(page.locator('.note-block-marker')).toHaveCount(0);
  await page.getByRole('button', { name: '解锁笔记', exact: true }).click();
  await expect(firstMarker).toBeHidden();
  await first.hover();
  await expect(firstMarker).toBeVisible();
  await page.screenshot({ path: join(root, '.test-runtime/note-hover-marker.png') });
});

for (const [label, tag, style] of [
  ['有序列表', 'ol', 'decimal'],
  ['无序列表', 'ul', 'disc'],
] as const) {
  test(`${label} shows native markers and keeps nested paragraph controls in one column`, async ({
    page,
  }) => {
    // Plugin fixtures omit Tailwind; include the desktop's list reset so this
    // catches missing markers instead of relying on browser default styles.
    await page.addStyleTag({ content: '@layer base { ol, ul { list-style: none; } }' });
    const editor = page.locator('.notes-editor .tiptap');
    const first = editor.locator('[data-block-id="first"]');
    const reference = page.locator('button[data-note-block="second"]');
    await editor.locator('[data-block-id="second"]').hover();
    const column = (await reference.boundingBox())!.x;
    await first.hover();
    await page.locator('button[data-note-block="first"]').click();
    await page.getByRole('menuitem', { name: label, exact: true }).click();
    const list = editor.locator(tag).first();
    await expect(list).toHaveCSS('list-style-type', style);
    await expect(page.locator('.floating-menu[aria-label="段落格式"]')).toHaveCount(0);
    await list.locator('p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('第二项');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('嵌套项目');
    await expect(list.locator('li')).toHaveCount(3);
    await expect(list.locator(tag)).toHaveCSS('list-style-type', tag === 'ul' ? 'square' : style);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('第三级项目');
    await expect(list.locator('li')).toHaveCount(4);
    await expect(list.locator(`${tag} ${tag}`)).toHaveCSS(
      'list-style-type',
      tag === 'ul' ? 'note-triangle' : style,
    );
    const nested = list.locator(`${tag} p`).first();
    await nested.hover();
    const control = nested.locator('.note-block-marker');
    await expect(control).toBeVisible();
    expect((await control.boundingBox())!.x).toBeCloseTo(column, 1);
    // The full gutter remains traversable even across several list levels.
    const paragraph = (await nested.boundingBox())!;
    const button = (await control.boundingBox())!;
    await page.mouse.move(button.x + button.width + 4, paragraph.y + button.height / 2);
    await expect(control).toBeVisible();
    await control.click();
    await expect(page.getByRole('menu', { name: '段落格式', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 850, height: 900 });
    await nested.hover();
    const resizedColumn = (await control.boundingBox())!.x;
    await editor.locator('[data-block-id="second"]').hover();
    expect(resizedColumn).toBeCloseTo((await reference.boundingBox())!.x, 1);
    await nested.hover();
    await page.screenshot({ path: join(root, `.test-runtime/notes-${style}-list.png`) });
    await page.getByRole('button', { name: '锁定笔记', exact: true }).click();
    await expect(list).toHaveCSS('list-style-type', style);
    await expect(editor.locator('.note-block-marker')).toHaveCount(0);
  });
}

for (const label of ['引用', '任务列表', '插入表格', '代码块']) {
  test(`${label} keeps its paragraph control aligned with ordinary text`, async ({ page }) => {
    const first = page.locator('.tiptap [data-block-id="first"]');
    await page.locator('.tiptap [data-block-id="second"]').hover();
    const column = (await page.locator('button[data-note-block="second"]').boundingBox())!.x;
    await first.hover();
    await page.locator('button[data-note-block="first"]').click();
    await page.getByRole('menuitem', { name: label, exact: true }).click();
    const block = page.locator('.tiptap .note-block').first();
    await block.hover({ position: { x: 2, y: 2 } });
    const control = page.locator('.note-block-marker.is-hovered');
    await expect(control).toBeVisible();
    expect((await control.boundingBox())!.x).toBeCloseTo(column, 1);
  });
}

test('dividers occupy a paragraph row with a centered marker and stable locked spacing', async ({
  page,
}) => {
  const editor = page.locator('.notes-editor .tiptap');
  const before = editor.locator('[data-block-id="first"]');
  const after = editor.locator('[data-block-id="second"]');
  await after.hover();
  await page.locator('button[data-note-block="second"]').click();
  await page.getByRole('menuitem', { name: '分隔线', exact: true }).click();
  await expect(page.locator('.floating-menu[aria-label="段落格式"]')).toHaveCount(0);
  const rule = editor.locator('hr');
  await expect(rule).toHaveCount(1);
  for (const width of [1440, 850]) {
    await page.setViewportSize({ width, height: 1000 });
    await rule.hover();
    const marker = page.getByRole('button', { name: '段落格式：—', exact: true });
    await expect(marker).toBeVisible();
    const line = (await rule.boundingBox())!;
    const button = (await marker.boundingBox())!;
    const previous = (await before.boundingBox())!;
    const next = (await after.boundingBox())!;
    expect(line.height).toBeGreaterThanOrEqual(30);
    expect(line.x).toBeCloseTo(previous.x, 1);
    expect(line.width).toBeCloseTo(previous.width, 1);
    expect(button.y + button.height / 2).toBeCloseTo(line.y + line.height / 2, 1);
    expect(line.y + line.height / 2 - previous.y - previous.height).toBeGreaterThanOrEqual(16);
    expect(next.y - line.y - line.height / 2).toBeGreaterThanOrEqual(16);
    await marker.click();
    await expect(page.getByRole('menu', { name: '段落格式', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await rule.hover();
  await page.screenshot({ path: join(root, '.test-runtime/notes-divider-spacing.png') });
  const editableRect = (await rule.boundingBox())!;
  await page.getByRole('button', { name: '锁定笔记', exact: true }).click();
  await expect(editor.locator('.note-block-marker')).toHaveCount(0);
  expect((await rule.boundingBox())!.y).toBeCloseTo(editableRect.y, 1);
});

test('task checkboxes align with the first text line across wrapping and nested tasks', async ({
  page,
}) => {
  const editor = page.locator('.notes-editor .tiptap');
  await editor.locator('[data-block-id="first"]').hover();
  await page.locator('button[data-note-block="first"]').click();
  await page.getByRole('menuitem', { name: '任务列表', exact: true }).click();
  await expect(page.locator('.floating-menu[aria-label="段落格式"]')).toHaveCount(0);
  const tasks = editor.locator('ul[data-type="taskList"] > li');
  const task = tasks.first();
  const paragraph = task.locator(':scope > div > p').first();
  await paragraph.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.insertText('1'.repeat(160));
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('子任务保持首行对齐');
  await expect(tasks).toHaveCount(2);
  for (const width of [1440, 850]) {
    await page.setViewportSize({ width, height: 1000 });
    const rows = await tasks.evaluateAll((items) =>
      items.map((item) => {
        const checkbox = item.querySelector(':scope > label > input')!.getBoundingClientRect();
        const paragraph = item.querySelector(':scope > div > p')!;
        const text = Array.from(paragraph.childNodes).find(
          (child) => child.nodeType === Node.TEXT_NODE && child.textContent!.length > 0,
        )!;
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 1);
        const firstCharacter = range.getBoundingClientRect();
        return {
          offset: Math.abs(
            checkbox.y + checkbox.height / 2 - firstCharacter.y - firstCharacter.height / 2,
          ),
          right: item.getBoundingClientRect().right,
          height: paragraph.getBoundingClientRect().height,
          lineHeight: parseFloat(getComputedStyle(paragraph).lineHeight),
        };
      }),
    );
    const bounds = (await editor.boundingBox())!;
    for (const row of rows) {
      expect(row.offset).toBeLessThan(2);
      expect(row.right).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
    }
    expect(rows[0].height).toBeGreaterThan(rows[0].lineHeight * 1.5);
  }
  const checkbox = task.locator(':scope > label > input');
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  await paragraph.hover();
  await page.screenshot({ path: join(root, '.test-runtime/notes-task-alignment.png') });
});

test('an opened paragraph menu pins its marker and closing rechecks the stationary pointer', async ({
  page,
}) => {
  const first = page.locator('.tiptap [data-block-id="first"]');
  const second = page.locator('.tiptap [data-block-id="second"]');
  const firstMarker = page.locator('button[data-note-block="first"]');
  const secondMarker = page.locator('button[data-note-block="second"]');
  const menu = page.getByRole('menu', { name: '段落格式', exact: true });
  await first.hover();
  await firstMarker.click();
  await menu.getByRole('menuitem', { name: '添加书签', exact: true }).hover();
  await expect(firstMarker).toBeVisible();
  await expect(firstMarker).toHaveAttribute('aria-expanded', 'true');
  await second.hover();
  await expect(firstMarker).toBeVisible();
  await expect(secondMarker).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(firstMarker).toBeHidden();
  await expect(secondMarker).toBeVisible();
  await expect(firstMarker).toHaveAttribute('aria-expanded', 'false');

  await first.hover();
  await firstMarker.click();
  await menu.getByRole('menuitem', { name: '段落文字颜色', exact: true }).hover();
  await first.hover();
  await page.keyboard.press('Escape');
  await expect(firstMarker).toBeVisible();
  await expect(secondMarker).toBeHidden();

  await firstMarker.click();
  await page.getByRole('heading', { name: '笔记', exact: true }).hover();
  await expect(firstMarker).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(firstMarker).toBeHidden();
  await expect(secondMarker).toBeHidden();

  await first.hover();
  await firstMarker.click();
  await menu.getByRole('menuitem', { name: '添加书签', exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(firstMarker).toBeHidden();
});
for (const [label, mark, tag, otherLabel, otherTag] of [
  ['上标', 'superscript', 'sup', '下标', 'sub'],
  ['下标', 'subscript', 'sub', '上标', 'sup'],
] as const) {
  test(`${mark} toggles, excludes its counterpart and survives save, reopen, history and Markdown`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const editor = page.locator('.notes-editor .tiptap');
    const first = editor.locator('p').first();
    await first.click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await expect(page.locator('.note-inline-menu .floating-menu-interior')).toHaveCSS(
      'filter',
      'none',
    );
    const button = page.getByRole('button', { name: label, exact: true });
    await button.click();
    await expect(first.locator(tag)).toHaveText('第一段可以独立设置格式');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(first.locator(tag)).toHaveCSS('font-size', '10.5px');
    await button.click();
    await expect(first.locator(tag)).toHaveCount(0);
    await page.getByRole('button', { name: otherLabel, exact: true }).click();
    await expect(first.locator(otherTag)).toHaveCount(1);
    await button.click();
    await expect(first.locator(otherTag)).toHaveCount(0);
    await page.getByRole('button', { name: '加粗', exact: true }).click();
    await expect(first.locator(`${tag} strong, strong ${tag}`)).toHaveCount(1);
    await page.getByRole('button', { name: '清除格式', exact: true }).click();
    await expect(first.locator('sup, sub, strong')).toHaveCount(0);
    await button.click();
    await page.keyboard.press('Escape');
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as any).noteFixture.documents[0].content.blocks[0].inlines[0].marks,
        ),
      )
      .toContainEqual({ type: mark });
    await page.getByRole('button', { name: '新建笔记', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '笔记标题' })).toHaveValue('未命名笔记');
    await page.getByRole('button', { name: '段落编辑验证', exact: true }).click();
    await expect(first.locator(tag)).toHaveText('第一段可以独立设置格式');
    await page.evaluate(() => {
      const fixture = (window as any).noteFixture;
      fixture.revisions.at(-1).result_content = structuredClone(fixture.documents[0].content);
    });
    await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
    const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
    await reader.getByRole('switch', { name: '显示更改' }).uncheck();
    await expect(reader.locator(`.tiptap ${tag}`)).toHaveText('第一段可以独立设置格式');
    await reader.getByRole('button', { name: '返回文档', exact: true }).click();
    await page.evaluate(() => {
      (window as any).isTauri = true;
      (window as any).__TAURI_INTERNALS__ = {
        invoke: async (command: string, payload: unknown) => {
          if (command === 'plugin:dialog|save') return 'C:\\fixture\\note.md';
          if (command === 'note_export') (window as any).noteExport = payload;
        },
      };
    });
    await page.getByRole('button', { name: '管理笔记：段落编辑验证', exact: true }).click();
    await page.getByRole('menuitem', { name: '导出为 Markdown', exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => (window as any).noteExport?.content))
      .toContain(`<${tag}>第一段可以独立设置格式</${tag}>`);
    await first.click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await expect(page.locator('.note-inline-menu .floating-menu-interior')).toHaveCSS(
      'filter',
      'none',
    );
    await expect(page.locator('.note-inline-menu .floating-menu-interior')).toHaveCSS(
      'opacity',
      '1',
    );
    await page.screenshot({
      path: join(root, `.test-runtime/notes-${mark}.png`),
      fullPage: true,
    });
    await editor.evaluate((element) => {
      (element as any).editor.commands.setContent((window as any).noteExport.content, {
        contentType: 'markdown',
      });
    });
    await expect(editor.locator(`p ${tag}`)).toHaveText('第一段可以独立设置格式');
  });
}

test('selection toolbar formats text, block menu converts headings, and lock removes editability', async ({
  page,
}) => {
  const editor = page.locator('.tiptap');
  await editor.locator('p').first().click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toBeVisible();
  await page.getByRole('button', { name: '加粗', exact: true }).click();
  await expect(editor.locator('p').first().locator('strong')).toHaveText('第一段可以独立设置格式');
  await page.keyboard.press('Escape');
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  await page.getByRole('menuitemcheckbox', { name: 'H2 二级标题' }).click();
  await expect(editor.locator('h2')).toContainText('第一段可以独立设置格式');
  await editor.locator('h2').hover();
  await expect(page.locator('button[data-note-block="first"] svg.lucide-heading-2')).toHaveCount(1);
  await page.getByRole('button', { name: '锁定笔记', exact: true }).click();
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  await expect(page.getByRole('heading', { name: '段落编辑验证' })).toBeVisible();
  await editor.locator('h2').click();
  await page.keyboard.type('不能写入');
  await expect(editor).not.toContainText('不能写入');
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toHaveCount(0);
  await page.getByRole('button', { name: '解锁笔记', exact: true }).click();
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  await editor.locator('p').last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('解锁后新段落');
  await expect(page.locator('[data-note-block]')).toHaveCount(3);
  expect(
    await page
      .locator('[data-note-block]')
      .evaluateAll(
        (elements) =>
          new Set(elements.map((element) => (element as HTMLElement).dataset.noteBlock)).size,
      ),
  ).toBe(3);
});

test('text tools wait for pointer release and keyboard selection completion', async ({ page }) => {
  const paragraph = page.locator('.tiptap p').first();
  const rect = (await paragraph.boundingBox())!;
  await page.mouse.move(rect.x + 2, rect.y + 12);
  await page.mouse.down();
  await page.mouse.move(rect.x + 110, rect.y + 12, { steps: 6 });
  await page.waitForTimeout(100);
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toHaveCount(0);
  expect(await page.evaluate(() => getSelection()?.toString().length)).toBeGreaterThan(0);
  await page.mouse.move(rect.x + 150, rect.y + 12, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toBeVisible();
  await paragraph.click();
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.waitForTimeout(100);
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toHaveCount(0);
  await page.keyboard.up('Shift');
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toBeVisible();
});

for (const [direction, width] of [
  ['forward', 1440],
  ['backward', 850],
] as const) {
  test(`text toolbar follows the actual ${direction} selection on wrapped list lines`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height: 700 });
    const editor = page.locator('.notes-editor .tiptap');
    const paragraph = editor.locator('[data-block-id="first"]');
    await paragraph.click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.insertText('0123456789'.repeat(60));
    await paragraph.hover();
    await page.locator('button[data-note-block="first"]').click();
    await page.getByRole('menuitem', { name: '有序列表', exact: true }).click();
    await expect(page.locator('.floating-menu[aria-label="段落格式"]')).toHaveCount(0);
    const points = await paragraph.evaluate((element) => {
      const text = Array.from(element.childNodes).find((node) => node.nodeType === Node.TEXT_NODE)!;
      const range = document.createRange();
      const lines = new Map<number, number[]>();
      for (let i = 0; i < text.textContent!.length; i++) {
        range.setStart(text, i);
        range.setEnd(text, i + 1);
        const y = range.getBoundingClientRect().top;
        const indices = lines.get(y) ?? [];
        indices.push(i);
        lines.set(y, indices);
      }
      const rows = [...lines.values()];
      const line = rows[2];
      const start = line[Math.floor(line.length / 2)];
      range.setStart(text, start);
      range.setEnd(text, start + 12);
      const rect = range.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        y: rect.top + rect.height / 2,
        multiStart: start,
        multiEnd: rows[3][Math.floor(rows[3].length / 2)],
      };
    });
    await page.mouse.move(direction === 'forward' ? points.left : points.right, points.y);
    await page.mouse.down();
    await page.mouse.move(direction === 'forward' ? points.right : points.left, points.y, {
      steps: 8,
    });
    await page.mouse.up();
    const toolbar = page.getByRole('toolbar', { name: '文字格式' });
    const expectNearSelection = async () => {
      await expect(toolbar).toBeVisible();
      await expect
        .poll(async () => {
          const selected = await page.evaluate(() => {
            const selection = getSelection()!;
            const range = selection.getRangeAt(0);
            const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
            const reversed =
              selection.focusNode === range.startContainer &&
              selection.focusOffset === range.startOffset;
            const rect = reversed ? rects[0] : rects.at(-1)!;
            return { center: rect.left + rect.width / 2, top: rect.top };
          });
          const menu = (await toolbar.boundingBox())!;
          // Wider toolbars shift inward near the viewport edge instead of clipping controls.
          const center = Math.max(
            menu.width / 2 + 10,
            Math.min(selected.center, page.viewportSize()!.width - menu.width / 2 - 10),
          );
          return Math.max(
            Math.abs(menu.x + menu.width / 2 - center),
            Math.abs(menu.y + menu.height + 8 - selected.top),
          );
        })
        .toBeLessThan(2);
    };
    await expectNearSelection();
    const firstPosition = (await toolbar.boundingBox())!;
    await page.getByRole('button', { name: '加粗', exact: true }).click();
    const formattedPosition = (await toolbar.boundingBox())!;
    expect(formattedPosition.x).toBeCloseTo(firstPosition.x, 1);
    expect(formattedPosition.y).toBeCloseTo(firstPosition.y, 1);
    await page.getByRole('button', { name: '加粗', exact: true }).click();
    await paragraph.evaluate(
      (element, { direction, from, to }) => {
        const text = Array.from(element.childNodes).find(
          (node) => node.nodeType === Node.TEXT_NODE,
        )!;
        getSelection()!.setBaseAndExtent(
          text,
          direction === 'forward' ? from : to,
          text,
          direction === 'forward' ? to : from,
        );
      },
      { direction, from: points.multiStart, to: points.multiEnd },
    );
    await expectNearSelection();
    await page.screenshot({
      path: join(root, `.test-runtime/notes-selection-${direction}-multiline.png`),
    });
    // A fresh selection gets a fresh position; actions in that menu keep it fixed.
    await paragraph.evaluate((element) => {
      const text = Array.from(element.childNodes).find((node) => node.nodeType === Node.TEXT_NODE)!;
      getSelection()!.setBaseAndExtent(text, 15, text, 27);
    });
    await expectNearSelection();
    let fixed = (await toolbar.boundingBox())!;
    const expectFixed = async () => {
      await expect(toolbar).toBeVisible();
      const bounds = (await toolbar.boundingBox())!;
      expect(bounds.x).toBeCloseTo(fixed.x, 1);
      expect(bounds.y).toBeCloseTo(fixed.y, 1);
    };
    const scrollWithMenu = async (amount: number) => {
      const beforeScroll = (await editor.boundingBox())!;
      const menuBeforeScroll = (await toolbar.boundingBox())!;
      await page.locator('.notes-main').evaluate((element, amount) => {
        element.scrollTop += amount;
      }, amount);
      const afterScroll = (await editor.boundingBox())!;
      const delta = afterScroll.y - beforeScroll.y;
      expect(Math.abs(delta)).toBeGreaterThan(10);
      await expect
        .poll(async () => (await toolbar.boundingBox())!.y)
        .toBeCloseTo(menuBeforeScroll.y + delta, 1);
      fixed = (await toolbar.boundingBox())!;
    };
    await scrollWithMenu(60);
    await page.screenshot({ path: join(root, `.test-runtime/notes-selection-${direction}.png`) });
    const selectedText = await page.evaluate(() => getSelection()!.toString());
    expect(selectedText).toHaveLength(12);
    await page.getByRole('button', { name: '加粗', exact: true }).click();
    await expect(paragraph.locator('strong')).toHaveText(selectedText);
    await expectFixed();
    for (const label of ['斜体', '下划线', '删除线', '行内代码', '清除格式']) {
      await page.getByRole('button', { name: label, exact: true }).click();
      await expectFixed();
    }
    await page.getByRole('button', { name: '文字颜色', exact: true }).click();
    await expect(toolbar.locator('.note-colors')).toBeVisible();
    await expectFixed();
    await scrollWithMenu(-30);
    await page.getByRole('button', { name: '设置颜色 #086ad8', exact: true }).click();
    await expectFixed();
  });
}

test('quick reselection positions the menu at the new range before locking it', async ({
  page,
}) => {
  const paragraph = page.locator('.notes-editor .tiptap p').first();
  await paragraph.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.insertText('0123456789'.repeat(60));
  const toolbar = page.locator('.note-inline-menu[data-state="open"]');
  for (const start of [5, 80, 10, 90, 15, 75]) {
    const selection = await paragraph.evaluate((element, start) => {
      const text = Array.from(element.childNodes).find((node) => node.nodeType === Node.TEXT_NODE)!;
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + 12);
      const rect = range.getBoundingClientRect();
      return { x: rect.x, y: rect.y, right: rect.right, height: rect.height };
    }, start);
    if (start > 70) {
      await paragraph.evaluate((element, start) => {
        const text = Array.from(element.childNodes).find(
          (node) => node.nodeType === Node.TEXT_NODE,
        )!;
        getSelection()!.setBaseAndExtent(text, start, text, start + 12);
      }, start);
    } else {
      await page.mouse.move(selection.x, selection.y + selection.height / 2);
      await page.mouse.down();
      await page.mouse.move(selection.right, selection.y + selection.height / 2);
      await page.mouse.up();
    }
    await expect(toolbar).toBeVisible();
    await expect
      .poll(async () => {
        const menu = (await toolbar.boundingBox())!;
        return Math.abs(menu.x + menu.width / 2 - (selection.x + selection.right) / 2);
      })
      .toBeLessThan(2);
    const initial = (await toolbar.boundingBox())!;
    await page.getByRole('button', { name: '斜体', exact: true }).click();
    const after = (await toolbar.boundingBox())!;
    expect(after.x).toBeCloseTo(initial.x, 1);
    expect(after.y).toBeCloseTo(initial.y, 1);
    await page.getByRole('button', { name: '斜体', exact: true }).click();
  }
  await page.screenshot({
    path: join(root, '.test-runtime/notes-selection-quick-reselection.png'),
  });
});

for (const [label, alignment, lastLine] of [
  ['两端对齐', 'justify', 'auto'],
  ['分散对齐', 'distribute', 'justify'],
] as const) {
  test(`${label} lays out the last line correctly and survives save, reopen and history`, async ({
    page,
  }) => {
    const editor = page.locator('.notes-editor .tiptap');
    const first = editor.locator('[data-block-id="first"]');
    const openMenu = async () => {
      await first.hover();
      await page.locator('button[data-note-block="first"]').click();
    };
    await openMenu();
    await page.getByRole('menuitemcheckbox', { name: label, exact: true }).click();
    await expect(first).toHaveCSS('text-align', 'justify');
    await expect(first).toHaveCSS('text-align-last', lastLine);
    await expect(editor.locator('[data-block-id="second"]')).toHaveCSS('text-align', 'start');
    const fillsLine = await first.evaluate((element) => {
      const text = [...element.childNodes].find((node) => node.nodeType === Node.TEXT_NODE)!;
      const range = document.createRange();
      range.selectNodeContents(text);
      return Math.abs(range.getBoundingClientRect().width - element.clientWidth) < 2;
    });
    expect(fillsLine).toBe(alignment === 'distribute');
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as any).noteFixture.documents[0].content.blocks[0].attrs.textAlign,
        ),
      )
      .toBe(alignment);
    await page.getByRole('button', { name: '新建笔记', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '笔记标题' })).toHaveValue('未命名笔记');
    await page.getByRole('button', { name: '段落编辑验证', exact: true }).click();
    await expect(first).toHaveCSS('text-align-last', lastLine);
    await openMenu();
    await expect(page.getByRole('menuitemcheckbox', { name: label, exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.keyboard.press('Escape');
    await editor.evaluate((element) => {
      const current = (element as any).editor;
      current.commands.setContent(current.getHTML());
    });
    await expect(first).toHaveCSS('text-align-last', lastLine);
    await page.evaluate(() => {
      const fixture = (window as any).noteFixture;
      fixture.revisions.at(-1).result_content = structuredClone(fixture.documents[0].content);
    });
    await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
    const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
    await reader.getByRole('switch', { name: '显示更改' }).uncheck();
    await expect(reader.locator('.tiptap [data-block-id="first"]')).toHaveCSS(
      'text-align-last',
      lastLine,
    );
    await reader.getByRole('button', { name: '返回文档', exact: true }).click();
    await openMenu();
    await page.getByRole('menuitemcheckbox', { name: '左对齐', exact: true }).click();
    await expect(first).toHaveCSS('text-align', 'left');
    await expect(first).toHaveCSS('text-align-last', 'auto');
  });
}

test('alignment is first and the editor more trigger toggles its own menu', async ({ page }) => {
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  const menu = page.getByRole('menu', { name: '段落格式', exact: true });
  expect(
    await menu
      .locator('.floating-menu-interior')
      .evaluate((element) => element.firstElementChild?.className),
  ).toBe('note-align');
  await menu.getByRole('menuitemcheckbox', { name: '居中对齐', exact: true }).click();
  await expect(page.locator('.tiptap p').first()).toHaveCSS('text-align', 'center');
  const more = page.getByRole('button', { name: '笔记更多操作', exact: true });
  for (let index = 0; index < 4; index++) {
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', index % 2 ? 'false' : 'true');
    if (index % 2)
      await expect(page.getByRole('menu', { name: '笔记更多操作', exact: true })).toBeHidden();
    else
      await expect(
        page.getByRole('menu', { name: '笔记更多操作', exact: true }).getByRole('menuitem'),
      ).toHaveCount(6);
  }
});

for (const width of [1440, 540]) {
  test(`color disclosure keeps the toolbar width and animates its glass at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.locator('.tiptap p').first().click();
    await expect(page.locator('.notes-editor .tiptap')).toBeFocused();
    await page.keyboard.press('Home');
    await page.keyboard.down('Shift');
    await page.keyboard.press('End');
    await page.keyboard.up('Shift');
    const toolbar = page.locator('.note-inline-menu');
    await expect(toolbar).toBeVisible();
    const original = (await toolbar.boundingBox())!;
    await page.evaluate(() => {
      (window as any).paletteFrames = new Promise((resolve) => {
        document.addEventListener(
          'click',
          () => {
            const start = performance.now(),
              frames: { width: number; height: number; x: number; y: number }[] = [];
            const sample = () => {
              const rect = document.querySelector('.note-inline-menu')!.getBoundingClientRect();
              frames.push({ width: rect.width, height: rect.height, x: rect.x, y: rect.y });
              if (performance.now() - start < 420) requestAnimationFrame(sample);
              else resolve(frames);
            };
            requestAnimationFrame(sample);
          },
          { once: true, capture: true },
        );
      });
    });
    await page.getByRole('button', { name: '文字颜色', exact: true }).click();
    await expect(
      toolbar.getByLabel('文字颜色', { exact: true }).filter({ has: page.locator('button') }),
    ).toBeVisible();
    const frames = (await page.evaluate(() => (window as any).paletteFrames)) as {
      width: number;
      height: number;
      x: number;
      y: number;
    }[];
    expect(Math.max(...frames.map((frame) => frame.width))).toBeLessThanOrEqual(original.width + 1);
    expect(new Set(frames.map((frame) => Math.round(frame.height))).size).toBeGreaterThan(2);
    for (const frame of frames) {
      expect(frame.x).toBeCloseTo(original.x, 1);
      expect(frame.y).toBeCloseTo(original.y, 1);
    }
    await page.getByRole('button', { name: '设置颜色 #086ad8', exact: true }).click();
    await page.getByRole('button', { name: '文字背景色', exact: true }).click();
    await page.getByRole('button', { name: '设置颜色 #fff3c4', exact: true }).click();
    expect((await toolbar.boundingBox())!.width).toBeCloseTo(original.width, 0);
    const bounds = (await toolbar.boundingBox())!;
    expect(bounds.x).toBeCloseTo(original.x, 1);
    expect(bounds.y).toBeCloseTo(original.y, 1);
    const panel = (await toolbar.locator('.note-colors').boundingBox())!;
    expect(panel.x).toBeGreaterThanOrEqual(bounds.x);
    expect(panel.x + panel.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
    await page.screenshot({ path: join(root, `.test-runtime/note-color-panel-${width}.png`) });
  });
}

test('paragraph colors, tables and reduced motion keep the same editor and menu semantics', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  const menu = page.getByRole('menu', { name: '段落格式', exact: true });
  await expect(menu).toBeVisible();
  await page.getByRole('menuitem', { name: '段落背景颜色', exact: true }).click();
  await page.getByRole('button', { name: '设置颜色 #fff3c4', exact: true }).click();
  await expect(page.locator('.tiptap p').first()).toHaveCSS(
    'background-color',
    'rgb(255, 243, 196)',
  );
  await page.keyboard.press('Escape');
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  await page.getByRole('menuitem', { name: '插入表格', exact: true }).click();
  await expect(page.locator('.tiptap table')).toHaveCount(1);
  await expect(page.locator('.tiptap table tr')).toHaveCount(3);
  await page.locator('.tiptap table').hover({ position: { x: 1, y: 1 } });
  await expect(page.getByRole('button', { name: '段落格式：表格', exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: '段落格式：表格', exact: true }).locator('svg.lucide-table'),
  ).toHaveCount(1);
  const viewport = page.viewportSize()!;
  await page.getByRole('button', { name: '段落格式：表格', exact: true }).click();
  await expect
    .poll(async () => {
      const rect = await page
        .locator('.floating-menu[aria-label="段落格式"][data-state="open"]')
        .boundingBox();
      return !!rect && rect.x >= 0 && rect.y >= 0 && rect.y + rect.height <= viewport.height + 1;
    })
    .toBe(true);
  await page.screenshot({ path: join(root, '.test-runtime/notes-block-menu.png'), fullPage: true });
});

test('group names toggle, root indentation matches, creation and double-click rename stay inline', async ({
  page,
}) => {
  await expect(page.getByRole('combobox', { name: '笔记分类' })).toHaveCount(0);
  const group = page.getByRole('button', { name: '工作记录', exact: true });
  const ungrouped = page.getByRole('button', { name: '未分组', exact: true });
  expect(
    await group.evaluate(
      (element) => getComputedStyle(element.closest('.notes-tree-row')!).paddingLeft,
    ),
  ).toBe(
    await ungrouped.evaluate(
      (element) => getComputedStyle(element.closest('.notes-tree-row')!).paddingLeft,
    ),
  );
  await group.click();
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeHidden();
  await group.click();
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '新建分组', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const rename = page.getByRole('textbox', { name: '重命名分组', exact: true });
  await rename.fill('新建子组');
  await rename.press('Enter');
  await expect(page.getByRole('button', { name: '新建子组', exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => {
      const fixture = (window as any).noteFixture;
      return fixture.folders.find((row: any) => row.name === '新建子组').parent_id;
    }),
  ).toBe('root');
  await page.getByRole('button', { name: '新建子组', exact: true }).dblclick();
  await rename.fill('取消改名');
  await rename.press('Escape');
  await expect(page.getByRole('button', { name: '新建子组', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '新建子组', exact: true }).dblclick();
  await rename.fill('原地改名');
  await rename.press('Enter');
  await expect(page.getByRole('button', { name: '原地改名', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '段落编辑验证', exact: true }).dblclick();
  const note = page.getByRole('textbox', { name: '重命名笔记', exact: true });
  await note.fill('笔记改名');
  await note.press('Enter');
  await expect(page.getByRole('textbox', { name: '笔记标题', exact: true })).toHaveValue(
    '笔记改名',
  );
});

test('rapid menu toggles keep every item and the text layer unclipped', async ({ page }) => {
  const button = page.getByRole('button', { name: '管理分组：工作记录', exact: true });
  for (let index = 0; index < 5; index++) {
    await button.click();
    if (index % 2 === 0)
      await expect(page.getByRole('menuitem', { name: '新建子分组', exact: true })).toBeVisible();
  }
  await expect(page.getByRole('menu', { name: '文档管理' }).getByRole('menuitem')).toHaveCount(3);
  await expect(page.locator('.floating-menu-interior')).toHaveCSS('clip-path', 'none');
  await expect(page.locator('.floating-menu-interior')).toHaveCSS('filter', 'none');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '管理笔记：段落编辑验证', exact: true }).click();
  for (const name of ['重命名笔记', '收藏笔记', '导出为 Markdown', '移动到分组…', '移入回收站'])
    await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: '收藏笔记', exact: true }).click();
  await page.getByRole('button', { name: '管理笔记：段落编辑验证', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '取消收藏', exact: true })).toBeVisible();
  await expect(page.locator('.floating-menu-lens')).toHaveCSS(
    'background-color',
    'rgba(255, 255, 255, 0.7)',
  );
});

test('the opening glass surface blurs its backdrop before the opacity animation ends', async ({
  page,
}) => {
  await page.evaluate(observeMenuOpening);
  await page.getByRole('button', { name: '管理分组：工作记录', exact: true }).click();
  const sample = await page.evaluate(() => (window as any).menuOpticsReady);
  expect(sample.opacity).toBeGreaterThan(0);
  expect(sample.opacity).toBeLessThan(1);
  expect(sample.transform).not.toBe('none');
  expect(sample.background).toBe('rgba(255, 255, 255, 0.7)');
  expect(sample.refraction.length).toBeGreaterThan(0);
  expect(new Set(sample.refraction).size).toBe(1);
  expect(sample.refraction[0]).toBeGreaterThan(0);
  expect(sample.filter).toContain('blur(4px)');
  await expect(page.locator('.floating-menu-lens')).toHaveAttribute(
    'data-glass-renderer',
    'refractive',
  );
  const soft = await page.screenshot({ path: join(root, '.test-runtime/menu-opening-blur.png') });
  await page
    .locator('.floating-menu-lens')
    .evaluate((element) =>
      (element as HTMLElement).style.setProperty('--dialog-backdrop-blur', '0px'),
    );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const sharp = await page.screenshot({ path: join(root, '.test-runtime/menu-opening-sharp.png') });
  await expect(page.locator('.floating-menu-lens')).toHaveCSS('opacity', String(sample.opacity));
  const difference = await page.evaluate(menuBlurDifference, {
    soft: soft.toString('base64'),
    sharp: sharp.toString('base64'),
    ...sample,
  });
  expect(difference).toBeGreaterThan(3);
  await page.keyboard.press('Escape');
  await page.evaluate(() => document.querySelector('[data-menu-optics-backdrop]')?.remove());
});

test('a single menu lens has no rectangular joins against a uniform backdrop', async ({ page }) => {
  await page.evaluate(() => {
    const backdrop = document.createElement('div');
    backdrop.dataset.menuOpticsBackdrop = '';
    Object.assign(backdrop.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '1000',
      pointerEvents: 'none',
      background: '#718da9',
    });
    document.body.append(backdrop);
  });
  await page.getByRole('button', { name: '管理笔记：段落编辑验证', exact: true }).click();
  const lens = page.locator('.floating-menu-lens');
  await expect(lens).toHaveAttribute('data-glass-renderer', 'refractive');
  await expect(lens.locator('[data-glass-tile]')).toHaveCount(0);
  await expect(lens).toHaveCSS('opacity', '1');
  await lens.evaluate((element) => {
    element.parentElement!.querySelector<HTMLElement>('.floating-menu-interior')!.style.visibility =
      'hidden';
  });
  const source = await page.screenshot({
    path: join(root, '.test-runtime/menu-uniform-surface.png'),
  });
  const bounds = (await lens.boundingBox())!;
  const difference = await page.evaluate(menuSeamDifference, {
    source: source.toString('base64'),
    bounds,
    viewportWidth: page.viewportSize()!.width,
  });
  expect(difference).toBeLessThan(1);
  await page.evaluate(() => {
    const backdrop = document.querySelector<HTMLElement>('[data-menu-optics-backdrop]')!;
    Object.assign(backdrop.style, {
      background: 'white',
      font: '13px/24px monospace',
      color: '#202124',
      whiteSpace: 'pre',
    });
    backdrop.textContent = ('1111111111'.repeat(25) + '\n').repeat(50);
    document.querySelector<HTMLElement>('.floating-menu-interior')!.style.visibility = '';
  });
  await page.screenshot({ path: join(root, '.test-runtime/menu-text-backdrop.png') });
});

test('Chinese italics, strike and color selection are visible; code marker escapes scrolling clip', async ({
  page,
}) => {
  const editor = page.locator('.tiptap');
  await editor.locator('p').first().click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  await page.getByRole('button', { name: '斜体', exact: true }).click();
  await page.getByRole('button', { name: '删除线', exact: true }).click();
  await expect(editor.locator('em')).toHaveCSS('font-style', 'italic');
  await expect(editor.locator('s')).toHaveCSS('text-decoration-line', 'line-through');
  await expect(editor).toHaveCSS('font-synthesis', 'style');
  await page.getByRole('button', { name: '文字颜色', exact: true }).click();
  const blue = page.getByRole('button', { name: '设置颜色 #086ad8', exact: true });
  await blue.click();
  await expect(blue).toHaveAttribute('aria-pressed', 'true');
  await expect(blue).toHaveCSS('outline-width', '2px');
  await page.getByRole('button', { name: '文字背景色', exact: true }).click();
  const yellow = page.getByRole('button', { name: '设置颜色 #fff3c4', exact: true });
  await yellow.click();
  await expect(yellow).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    (window as any).isTauri = true;
    (window as any).__TAURI_INTERNALS__ = {
      invoke: async (command: string, payload: unknown) => {
        if (command === 'plugin:dialog|save') return 'C:\\fixture\\note.md';
        if (command === 'note_export') (window as any).noteExport = payload;
      },
    };
  });
  await page.getByRole('button', { name: '管理笔记：段落编辑验证', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出为 Markdown', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).noteExport?.content))
    .toContain('第一段可以独立设置格式');
  expect(await page.evaluate(() => (window as any).noteExport.content)).toContain('~~');
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  await page.getByRole('menuitem', { name: '代码块', exact: true }).click();
  const marker = page.getByRole('button', { name: '段落格式：</>', exact: true });
  await editor.locator('pre').hover();
  await expect(marker).toBeVisible();
  await expect(marker.locator('svg.lucide-code-xml')).toHaveCount(1);
  const markerRect = await marker.boundingBox();
  const pre = await editor.locator('pre').boundingBox();
  expect(markerRect!.x + markerRect!.width).toBeLessThanOrEqual(pre!.x);
  await expect(editor.locator('pre button')).toHaveCount(0);
  await marker.click();
  await expect(page.getByRole('menu', { name: '段落格式' })).toBeVisible();
  await page.keyboard.press('Escape');
  const title = page.getByRole('textbox', { name: '笔记标题' });
  await title.focus();
  await expect(title).toHaveCSS('outline-style', 'none');
  expect(
    await page
      .locator('.notes-title-field')
      .evaluate((element) => getComputedStyle(element, '::after').transformOrigin.split(' ')[0]),
  ).toBe('0px');
});

test('long press lifts only one row and animated indicators move between hierarchy levels', async ({
  page,
}) => {
  const source = page.getByRole('button', { name: '段落编辑验证', exact: true });
  const box = (await source.boundingBox())!;
  const start = { x: box.x + Math.min(55, box.width / 2), y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.waitForTimeout(370);
  await expect(page.locator('.notes-drag-overlay')).toBeVisible();
  const target = (await page.getByRole('button', { name: '未分组', exact: true }).boundingBox())!;
  await page.mouse.move(start.x, target.y + target.height / 2, { steps: 8 });
  await expect(page.locator('.notes-drop-indicator')).toHaveAttribute('data-drop-parent', '');
  await expect(page.locator('.notes-drop-indicator')).toHaveAttribute('data-drop-depth', '1');
  const rootGroup = (await page
    .getByRole('button', { name: '工作记录', exact: true })
    .boundingBox())!;
  await page.mouse.move(start.x + 20, rootGroup.y + rootGroup.height / 2, { steps: 8 });
  await expect(page.locator('.notes-drop-indicator')).toHaveAttribute('data-drop-parent', 'root');
  await page.mouse.up();
  await expect(page.locator('.notes-drag-overlay')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as any).noteFixture.documents[0].folder_id))
    .toBe('root');
});

test('dragging a group carries its subtree and auto-opens the destination', async ({ page }) => {
  const source = page.getByRole('button', { name: '界面设计', exact: true });
  const box = (await source.boundingBox())!;
  const start = { x: box.x + 45, y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.waitForTimeout(370);
  await expect(page.locator('.notes-drag-overlay strong')).toHaveText('界面设计');
  const target = page.getByRole('button', { name: '归档', exact: true });
  const rect = (await target.boundingBox())!;
  await page.mouse.move(start.x + 20, rect.y + rect.height / 2, { steps: 8 });
  await expect(page.locator('.notes-drop-indicator')).toHaveAttribute(
    'data-drop-parent',
    'archive',
  );
  await expect(target).toHaveAttribute('aria-expanded', 'true');
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as any).noteFixture.folders.find((row: any) => row.id === 'nested').parent_id,
      ),
    )
    .toBe('archive');
  expect(await page.evaluate(() => (window as any).noteFixture.documents[0].folder_id)).toBe(
    'nested',
  );
  await page.getByRole('button', { name: '界面设计', exact: true }).click();
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeVisible();
});
