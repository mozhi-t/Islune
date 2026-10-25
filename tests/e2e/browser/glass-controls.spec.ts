import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

const hostOf = (input: Locator) => input.locator('..');
const thumbOf = (input: Locator) => hostOf(input).locator('[class$="__thumb"]');
const pressureOf = (input: Locator) =>
  hostOf(input).evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).getPropertyValue('--control-press')),
  );

async function center(element: Locator) {
  const box = (await element.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function rest(input: Locator) {
  const thumb = thumbOf(input);
  await expect(hostOf(input)).toHaveAttribute('data-pressed', 'false');
  await expect(thumb).toHaveAttribute('data-control-active', 'false');
  await expect.poll(() => pressureOf(input)).toBeLessThan(0.001);
  // The active threshold precedes the pressure spring's final zero frame.
  // Wait for the actual resting material rather than sampling its last fade.
  await expect(thumb).toHaveCSS('backdrop-filter', 'none');
  await expect(thumb).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(thumb).toHaveCSS('background-image', 'none');
}

async function active(input: Locator) {
  const thumb = thumbOf(input);
  await expect(hostOf(input)).toHaveAttribute('data-pressed', 'true');
  await expect(thumb).toHaveAttribute('data-control-active', 'true');
  await expect(thumb).toHaveAttribute('data-glass-renderer', 'refractive');
  await expect.poll(async () => Math.abs((await pressureOf(input)) - 1)).toBeLessThan(0.001);
  // Shape and pressure have independent springs. Optical A/B samples must use
  // settled identical geometry rather than counting release/scale motion as light.
  await expect
    .poll(() =>
      thumb.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const host = element as HTMLElement;
        return Math.max(
          Math.abs(bounds.width / host.offsetWidth - 1.5),
          Math.abs(bounds.height / host.offsetHeight - 1.5),
        );
      }),
    )
    .toBeLessThan(0.001);
  const filterId = await thumb.getAttribute('data-glass-filter-id');
  expect(filterId).toBeTruthy();
  const maps = input.page().locator(`filter[id="${filterId}"] feDisplacementMap[data-refraction]`);
  await expect(maps).toHaveCount(7);
  expect(await thumb.evaluate((element) => getComputedStyle(element).backdropFilter)).toMatch(
    /url\(/,
  );
  return maps;
}

async function subscriptionSwitch(page: Page) {
  await page.goto('/subscriptions');
  await page
    .getByRole('toolbar', { name: '订阅与开销操作', exact: true })
    .getByRole('button', { name: '添加订阅', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: '添加订阅', exact: true });
  const control = dialog.getByRole('switch', { name: '自动续费', exact: true });
  await control.scrollIntoViewIfNeeded();
  return control;
}

async function observeQuickClick(input: Locator) {
  await input.evaluate((element) => {
    const probe = window as unknown as {
      __quickControlFrames: Promise<{ pressure: number; active: boolean }[]>;
    };
    const host = element.parentElement!;
    probe.__quickControlFrames = new Promise((resolve) => {
      element.addEventListener(
        'pointerdown',
        () => {
          const frames: { pressure: number; active: boolean }[] = [];
          const start = performance.now();
          const sample = () => {
            frames.push({
              pressure: Number.parseFloat(
                getComputedStyle(host).getPropertyValue('--control-press'),
              ),
              active:
                host.querySelector('[data-control-active]')?.getAttribute('data-control-active') ===
                'true',
            });
            if (performance.now() - start < 650) requestAnimationFrame(sample);
            else resolve(frames);
          };
          requestAnimationFrame(sample);
        },
        { once: true, capture: true },
      );
    });
  });
}

async function expectQuickClickFeedback(page: Page) {
  const frames = await page.evaluate(
    () =>
      (
        window as unknown as {
          __quickControlFrames: Promise<{ pressure: number; active: boolean }[]>;
        }
      ).__quickControlFrames,
  );
  expect(Math.max(...frames.map((frame) => frame.pressure))).toBeGreaterThan(0.15);
  expect(frames.filter((frame) => frame.active).length).toBeGreaterThan(1);
}

async function screenshotDifference(page: Page, first: Buffer, second: Buffer) {
  return page.evaluate(
    async ({ first, second }) => {
      async function decode(base64: string) {
        const bitmap = await createImageBitmap(
          new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/png' }),
        );
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        return context.getImageData(0, 0, canvas.width, canvas.height);
      }
      const a = await decode(first),
        b = await decode(second);
      if (a.width !== b.width || a.height !== b.height)
        throw new Error('Optical comparison requires identical geometry');
      let sum = 0,
        changed = 0,
        count = 0;
      for (let y = 2; y < a.height - 2; y++) {
        for (let x = 2; x < a.width - 2; x++) {
          const index = (y * a.width + x) * 4;
          let difference = 0;
          for (let channel = 0; channel < 3; channel++)
            difference += Math.abs(a.data[index + channel]! - b.data[index + channel]!);
          difference /= 3;
          sum += difference;
          if (difference > 2) changed++;
          count++;
        }
      }
      return { mean: sum / count, changedFraction: changed / count, pixels: count };
    },
    { first: first.toString('base64'), second: second.toString('base64') },
  );
}

async function expectWhiteCore(page: Page, screenshot: Buffer) {
  const fraction = await page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(
      new Blob([Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))], {
        type: 'image/png',
      }),
    );
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let white = 0,
      pixels = 0;
    for (let y = Math.ceil(canvas.height * 0.3); y < canvas.height * 0.7; y++)
      for (let x = Math.ceil(canvas.width * 0.3); x < canvas.width * 0.7; x++) {
        const index = (y * canvas.width + x) * 4;
        if (data[index]! >= 250 && data[index + 1]! >= 250 && data[index + 2]! >= 250) white++;
        pixels++;
      }
    return white / pixels;
  }, screenshot.toString('base64'));
  expect(fraction).toBeGreaterThan(0.98);
}

test('the subscription switch keeps its white resting thumb and native keyboard, click and single drag activation', async ({
  page,
}) => {
  const control = await subscriptionSwitch(page);
  await expect(control).toBeChecked();
  await rest(control);
  await control.focus();
  await page.keyboard.down('Space');
  await expect(hostOf(control)).toHaveAttribute('data-pressed', 'false');
  await page.keyboard.up('Space');
  await expect(control).not.toBeChecked();
  await observeQuickClick(control);
  await control.click();
  await expectQuickClickFeedback(page);
  await expect(control).toBeChecked();
  await rest(control);
  await control.evaluate((element) => {
    const probe = element as HTMLInputElement & { __changes?: number };
    probe.__changes = 0;
    element.addEventListener('change', () => probe.__changes!++);
  });
  const from = await center(thumbOf(control));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await active(control);
  await page.mouse.move(from.x - 28, from.y, { steps: 6 });
  await expect(hostOf(control)).toHaveAttribute('data-dragging', 'true');
  await page.mouse.up();
  await expect(control).not.toBeChecked();
  expect(
    await control.evaluate(
      (element) => (element as HTMLInputElement & { __changes: number }).__changes,
    ),
  ).toBe(1);
  await rest(control);
  await control.click();
  await expect(control).toBeChecked();
});

test('the range activates glass only when grabbing the thumb, while track clicks and keyboard preserve native values', async ({
  page,
}) => {
  await page.goto('/settings?section=appearance');
  const slider = page.getByRole('slider', { name: '背景柔和度', exact: true });
  await expect(slider).toBeEnabled();
  await expect(slider).toHaveAttribute('min', '0');
  await expect(slider).toHaveAttribute('max', '20');
  await expect(slider).toHaveAttribute('step', 'any');
  await rest(slider);
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(slider).toHaveValue('0');
  await page.keyboard.down('ArrowRight');
  await expect(slider).toHaveValue('1');
  await expect(hostOf(slider)).toHaveAttribute('data-pressed', 'false');
  await page.keyboard.up('ArrowRight');
  const bounds = (await slider.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width - 22, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await expect(hostOf(slider)).toHaveAttribute('data-pressed', 'false');
  await expect(thumbOf(slider)).toHaveCSS('backdrop-filter', 'none');
  await page.mouse.up();
  expect(Number(await slider.inputValue())).toBeGreaterThan(15);
  await page.keyboard.press('End');
  await expect(slider).toHaveValue('20');
  const from = await center(thumbOf(slider));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await active(slider);
  await page.mouse.move(bounds.x + 20, from.y, { steps: 8 });
  await page.mouse.up();
  await expect(slider).toHaveValue('0');
  await expect(slider).toHaveAttribute('aria-valuetext', '0 像素');
  await rest(slider);
});

test('the settings range moves continuously while its displayed and saved values are rounded', async ({
  page,
}) => {
  await page.goto('/settings?section=appearance');
  await page.evaluate(async () => {
    const main = Array.from(document.scripts).find((script) =>
      script.src.includes('/src/main.tsx'),
    )!.src;
    const core = performance
      .getEntriesByType('resource')
      .find((entry) => /\/services\/core\.ts(?:\?|$)/.test(entry.name))!.name;
    const { queryClient } = await import(/* @vite-ignore */ main);
    const { settings } = await import(/* @vite-ignore */ core);
    const originalGet = settings.get;
    const originalSet = settings.set;
    let saved: Record<string, unknown> = { glassBlur: 10 };
    const probe = window as unknown as {
      __sliderWrites: number[];
      __sliderRefresh: () => Promise<void>;
    };
    probe.__sliderWrites = [];
    settings.get = async (key: string) =>
      key === 'ui.preferences' ? structuredClone(saved) : originalGet(key);
    settings.set = async (key: string, value: Record<string, unknown>) => {
      if (key !== 'ui.preferences') return originalSet(key, value);
      saved = structuredClone(value);
      probe.__sliderWrites.push(Number(value.glassBlur));
    };
    probe.__sliderRefresh = () => queryClient.refetchQueries({ queryKey: ['preferences'] });
    await queryClient.cancelQueries({ queryKey: ['preferences'] });
    queryClient.setQueryData(['preferences'], saved);
  });
  const slider = page.getByRole('slider', { name: '背景柔和度', exact: true });
  const output = slider.locator('..').locator('..').locator('output');
  const writes = () =>
    page.evaluate(() => (window as unknown as { __sliderWrites: number[] }).__sliderWrites);
  await expect(slider).toHaveValue('10');
  const bounds = (await slider.boundingBox())!;
  const from = await center(thumbOf(slider));
  const moveTo = (value: number) =>
    page.mouse.move(bounds.x + 20 + (value / 20) * (bounds.width - 40), from.y);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await moveTo(13.2);
  const firstValue = Number(await slider.inputValue());
  const firstPosition = await center(thumbOf(slider));
  expect(firstValue).toBeGreaterThan(13);
  expect(firstValue).toBeLessThan(13.5);
  await expect(output).toHaveText('13 px');
  await moveTo(13.4);
  const secondValue = Number(await slider.inputValue());
  expect(secondValue).toBeGreaterThan(firstValue);
  expect(secondValue).toBeLessThan(13.5);
  expect((await center(thumbOf(slider))).x).toBeGreaterThan(firstPosition.x + 0.5);
  await expect(output).toHaveText('13 px');
  await moveTo(13.8);
  const finalValue = Number(await slider.inputValue());
  expect(finalValue).toBeGreaterThan(13.5);
  expect(finalValue).toBeLessThan(14);
  await expect(output).toHaveText('14 px');
  await expect(slider).toHaveAttribute('aria-valuetext', '14 像素');
  expect(await writes()).toEqual([]);
  await page.mouse.up();
  await expect.poll(writes).toEqual([14]);
  await page.evaluate(() =>
    (window as unknown as { __sliderRefresh: () => Promise<void> }).__sliderRefresh(),
  );
  expect(Number(await slider.inputValue())).toBeCloseTo(finalValue, 8);
  await page.keyboard.press('ArrowLeft');
  await expect(slider).toHaveValue('13');
  await expect(output).toHaveText('13 px');
  await expect.poll(writes).toEqual([14, 13]);
  await page.keyboard.press('Home');
  await expect(slider).toHaveValue('0');
  await page.keyboard.press('End');
  await expect(slider).toHaveValue('20');
  await expect.poll(writes).toEqual([14, 13, 0, 20]);
});

test('real settings navigation exposes a responsive switch and range without hover highlights', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await page.locator('.sidebar a[href="/settings"]').click();
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  const control = page.getByRole('switch', { name: '启动时恢复页面', exact: true });
  await expect(control).toBeEnabled();
  await rest(control);
  const thumb = thumbOf(control);
  const idle = await thumb.screenshot();
  const idleBox = (await thumb.boundingBox())!;
  await control.hover();
  await expect(thumb).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(thumb).toHaveCSS('backdrop-filter', 'none');
  const point = await center(thumb);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await active(control);
  const held = await thumb.screenshot();
  expect((await thumb.boundingBox())!.width).toBeGreaterThan(idleBox.width * 1.2);
  await page.mouse.move(point.x - 12, point.y + 2, { steps: 4 });
  await expect(hostOf(control)).toHaveAttribute('data-dragging', 'true');
  await page.mouse.up();
  await rest(control);
  await observeQuickClick(control);
  await control.click();
  await expectQuickClickFeedback(page);
  await rest(control);
  await page
    .getByRole('navigation', { name: '设置分类', exact: true })
    .getByRole('button', { name: '外观', exact: true })
    .click();
  const slider = page.getByRole('slider', { name: '背景柔和度', exact: true });
  await expect(slider).toBeEnabled();
  const grab = await center(thumbOf(slider));
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await active(slider);
  await page.mouse.up();
  await rest(slider);
  await testInfo.attach('settings-switch-rest', { body: idle, contentType: 'image/png' });
  await testInfo.attach('settings-switch-held', { body: held, contentType: 'image/png' });
});

for (const kind of ['switch', 'slider'] as const) {
  test(`the held ${kind} visibly refracts its live track, stretches in motion and returns to opaque white`, async ({
    page,
  }, testInfo) => {
    const input =
      kind === 'switch'
        ? await subscriptionSwitch(page)
        : (await page.goto('/settings?section=appearance'),
          page.getByRole('slider', { name: '背景柔和度', exact: true }));
    await expect(input).toBeEnabled();
    await rest(input);
    const thumb = thumbOf(input);
    const idleBox = (await thumb.boundingBox())!;
    const idle = await thumb.screenshot();
    await expectWhiteCore(page, idle);
    // A DOM pattern behind the real control makes lens distortion measurable.
    // No shader, input event or application data is replaced by this fixture.
    await hostOf(input).evaluate((element) => {
      (element as HTMLElement).style.backgroundImage =
        'repeating-linear-gradient(90deg,#06314d 0 4px,#fff 4px 8px,#e94b74 8px 12px,#00a6d5 12px 16px)';
    });
    const from = await center(thumb);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    const maps = await active(input);
    const heldBox = (await thumb.boundingBox())!;
    expect(heldBox.width).toBeGreaterThan(idleBox.width * 1.2);
    expect(heldBox.height).toBeGreaterThan(idleBox.height * 1.1);
    const scales = await maps.evaluateAll((elements) =>
      elements.map((element) => Number(element.getAttribute('scale'))),
    );
    expect(scales.every((scale) => scale > 0)).toBe(true);
    const refracted = await thumb.screenshot();
    await maps.evaluateAll((elements) =>
      elements.forEach((element) => element.setAttribute('scale', '0')),
    );
    const neutral = await thumb.screenshot();
    const neutralBox = (await thumb.boundingBox())!;
    expect(Math.abs(neutralBox.width - heldBox.width)).toBeLessThan(0.1);
    expect(Math.abs(neutralBox.height - heldBox.height)).toBeLessThan(0.1);
    const optical = await screenshotDifference(page, refracted, neutral);
    expect(optical.pixels).toBeGreaterThan(300);
    expect(optical.mean).toBeGreaterThan(0.7);
    expect(optical.changedFraction).toBeGreaterThan(0.05);
    await maps.evaluateAll(
      (elements, values) =>
        elements.forEach((element, index) => element.setAttribute('scale', String(values[index]))),
      scales,
    );
    const hostBefore = await hostOf(input).screenshot();
    await page.mouse.move(from.x - 12, from.y + 3, { steps: 2 });
    const moving = await hostOf(input).screenshot();
    const motion = await screenshotDifference(page, hostBefore, moving);
    expect(motion.mean).toBeGreaterThan(1);
    const movedBox = (await thumb.boundingBox())!;
    expect(
      Math.abs(movedBox.x - heldBox.x) + Math.abs(movedBox.width - heldBox.width),
    ).toBeGreaterThan(1);
    await page.mouse.up();
    await hostOf(input).evaluate((element) => {
      (element as HTMLElement).style.backgroundImage = '';
    });
    await rest(input);
    await expect.poll(async () => (await thumb.boundingBox())!.width).toBeCloseTo(idleBox.width, 1);
    const released = await thumb.screenshot();
    await expectWhiteCore(page, released);
    await observeQuickClick(input);
    const quickCenter = await center(thumb);
    await page.mouse.click(quickCenter.x, quickCenter.y);
    await expectQuickClickFeedback(page);
    await rest(input);
    for (const [label, body] of [
      ['idle-white', idle],
      ['held-refracted', refracted],
      ['held-neutral-optical-reference', neutral],
      ['dragging-glass', moving],
      ['released-white', released],
    ] as const)
      await testInfo.attach(label, { body, contentType: 'image/png' });
    const evidence = JSON.stringify({ optical, motion, idleBox, heldBox, movedBox }, null, 2);
    await testInfo.attach('optical-and-motion-evidence', {
      body: evidence,
      contentType: 'application/json',
    });
    const directory = new URL('../../../.test-runtime/ui/', import.meta.url);
    await mkdir(directory, { recursive: true });
    await writeFile(new URL(`press-glass-${kind}.json`, directory), evidence);
    await writeFile(new URL(`press-glass-${kind}-idle.png`, directory), idle);
    await writeFile(new URL(`press-glass-${kind}-held.png`, directory), refracted);
    await writeFile(new URL(`press-glass-${kind}-released.png`, directory), released);
  });
}

test('reduced motion removes held shape motion while preserving immediate pressure feedback and native semantics', async ({
  page,
}) => {
  await page.goto('/settings?section=appearance');
  const slider = page.getByRole('slider', { name: '背景柔和度', exact: true });
  await expect(slider).toBeEnabled();
  for (const preference of ['class', 'media']) {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('html').evaluate((element) => element.classList.remove('reduce-motion'));
    const from = await center(thumbOf(slider));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await active(slider);
    if (preference === 'class')
      await page.locator('html').evaluate((element) => element.classList.add('reduce-motion'));
    else await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect.poll(() => pressureOf(slider)).toBe(1);
    await expect.poll(async () => (await thumbOf(slider).boundingBox())!.width).toBe(40);
    await expect(thumbOf(slider)).toHaveAttribute('data-glass-renderer', 'refractive');
    await expect(thumbOf(slider)).toHaveCSS('background-color', 'rgba(255, 255, 255, 0)');
    await page.mouse.up();
    await expect.poll(() => pressureOf(slider)).toBe(0);
    await slider.focus();
    await page.keyboard.press('End');
    await expect(slider).toHaveValue('20');
    await expect(thumbOf(slider)).toHaveCSS('backdrop-filter', 'none');
    await page.keyboard.press('Home');
    await expect(slider).toHaveValue('0');
  }
});

test('solid transparency preferences retain native settings while suppressing held refraction', async ({
  page,
}) => {
  await page.goto('/settings?section=appearance');
  const slider = page.getByRole('slider', { name: '背景柔和度', exact: true });
  await expect(slider).toBeEnabled();
  for (const preference of ['reduce-transparency', 'high-contrast']) {
    await page.locator('html').evaluate((element, preference) => {
      element.classList.remove('reduce-transparency', 'high-contrast');
      element.classList.add(preference);
    }, preference);
    const from = await center(thumbOf(slider));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await expect(thumbOf(slider)).toHaveCSS('backdrop-filter', 'none');
    await expect(thumbOf(slider)).toHaveAttribute('data-glass-renderer', 'frosted');
    await page.mouse.up();
    await slider.focus();
    await page.keyboard.press('End');
    await expect(slider).toHaveValue('20');
  }
});
