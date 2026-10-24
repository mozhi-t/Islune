import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

type RafSnapshot = { pending: number; fired: number; requested: number };

declare global {
  interface Window {
    __liquidRafProbe: { snapshot: () => RafSnapshot };
  }
}

async function instrumentAnimationFrames(page: Page) {
  await page.addInitScript(() => {
    const request = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    const pending = new Set<number>();
    let fired = 0;
    let requested = 0;
    window.requestAnimationFrame = (callback) => {
      let id = 0;
      id = request((timestamp) => {
        pending.delete(id);
        fired++;
        callback(timestamp);
      });
      pending.add(id);
      requested++;
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      pending.delete(id);
      cancel(id);
    };
    window.__liquidRafProbe = {
      snapshot: () => ({ pending: pending.size, fired, requested }),
    };
  });
}

async function expectIdleFrames(page: Page) {
  // Allow finite startup/layout scheduling to settle. A perpetual loop never
  // passes the quiet interval, even if pending happens to be zero between ticks.
  await expect
    .poll(async () => {
      const before = await page.evaluate(() => window.__liquidRafProbe.snapshot());
      await page.waitForTimeout(250);
      const after = await page.evaluate(() => window.__liquidRafProbe.snapshot());
      return (
        after.pending === 0 && after.fired === before.fired && after.requested === before.requested
      );
    })
    .toBe(true);
}

async function inlineTransform(control: Locator) {
  return control.evaluate((element) => (element as HTMLElement).style.transform);
}

async function scaleOf(control: Locator) {
  return control.evaluate((element) => {
    const transform = getComputedStyle(element).transform;
    return transform === 'none' ? 1 : new DOMMatrixReadOnly(transform).a;
  });
}

async function comparePixels(page: Page, first: Buffer, second: Buffer, radius: number) {
  return page.evaluate(
    async ({ first, second, radius }) => {
      async function decode(base64: string) {
        const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        return context.getImageData(0, 0, canvas.width, canvas.height);
      }
      const a = await decode(first);
      const b = await decode(second);
      if (a.width !== b.width || a.height !== b.height) {
        throw new Error('The glass geometry changed between optical samples.');
      }
      const totals = { rim: 0, center: 0, all: 0, rimChanged: 0 };
      const counts = { rim: 0, center: 0, all: 0 };
      for (let y = 0; y < a.height; y++) {
        for (let x = 0; x < a.width; x++) {
          const qx = Math.abs(x + 0.5 - a.width / 2) - (a.width / 2 - radius);
          const qy = Math.abs(y + 0.5 - a.height / 2) - (a.height / 2 - radius);
          const distance = -(
            Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
            Math.min(Math.max(qx, qy), 0) -
            radius
          );
          if (distance < 2) continue;
          const offset = (y * a.width + x) * 4;
          let difference = 0;
          for (let channel = 0; channel < 3; channel++) {
            difference += Math.abs(a.data[offset + channel]! - b.data[offset + channel]!);
          }
          difference /= 3;
          totals.all += difference;
          counts.all++;
          if (distance <= 12) {
            totals.rim += difference;
            counts.rim++;
            if (difference > 2) totals.rimChanged++;
          } else if (distance >= Math.min(20, a.height * 0.35)) {
            totals.center += difference;
            counts.center++;
          }
        }
      }
      return {
        rimMean: totals.rim / counts.rim,
        centerMean: totals.center / counts.center,
        allMean: totals.all / counts.all,
        rimChangedFraction: totals.rimChanged / counts.rim,
        rimPixels: counts.rim,
        centerPixels: counts.center,
      };
    },
    { first: first.toString('base64'), second: second.toString('base64'), radius },
  );
}

for (const [colorScheme, width, height] of [
  ['light', 1440, 1000],
  ['dark', 1440, 1000],
  ['light', 780, 600],
  ['dark', 780, 600],
] as const) {
  test(`the ${colorScheme} ${width}px glass rim visibly refracts the live DOM backdrop`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/');
    const dock = page
      .getByRole('toolbar', { name: '主页操作', exact: true })
      .getByRole('button', { name: '编辑主页', exact: true });
    const geometry = (await dock.boundingBox())!;
    expect(geometry.width).toBeGreaterThanOrEqual(44);
    expect(Math.abs(geometry.width - geometry.height)).toBeLessThanOrEqual(1);
    await expect(dock).toHaveAttribute('data-glass-renderer', 'refractive');
    const filterId = await dock.getAttribute('data-glass-filter-id');
    expect(filterId).toBeTruthy();
    const maps = page.locator(`filter[id="${filterId}"] feDisplacementMap[data-refraction]`);
    await expect(maps).toHaveCount(3);
    const scales = await maps.evaluateAll((elements) =>
      elements.map((element) => Number(element.getAttribute('scale'))),
    );
    expect(scales.every((scale) => Number.isFinite(scale) && scale > 0)).toBe(true);
    expect(new Set(scales).size).toBe(3);

    await page.evaluate(() => {
      const backdrop = document.createElement('div');
      backdrop.dataset.testGlassBackdrop = '';
      Object.assign(backdrop.style, {
        position: 'fixed',
        inset: '0',
        zIndex: '44',
        pointerEvents: 'none',
        backgroundImage:
          'repeating-linear-gradient(90deg, #062b42 0px, #062b42 6px, #f6f8ff 6px, #f6f8ff 12px, #00c9d8 12px, #00c9d8 18px, #e74569 18px, #e74569 24px)',
        backgroundPosition: '0px 0px',
      });
      document.body.append(backdrop);
    });
    const radius = await dock.evaluate((element) => {
      const value = getComputedStyle(element).borderTopLeftRadius;
      const box = element.getBoundingClientRect();
      return value.includes('%')
        ? (Number.parseFloat(value) / 100) * Math.min(box.width, box.height)
        : Number.parseFloat(value);
    });
    const refracted = await dock.screenshot({ animations: 'disabled' });
    await maps.evaluateAll((elements) => {
      for (const element of elements) element.setAttribute('scale', '0');
    });
    const neutral = await dock.screenshot({ animations: 'disabled' });
    const opticalDifference = await comparePixels(page, refracted, neutral, radius);
    await testInfo.attach('optical-difference', {
      body: JSON.stringify(opticalDifference, null, 2),
      contentType: 'application/json',
    });
    await testInfo.attach('refracted-rim', { body: refracted, contentType: 'image/png' });
    await testInfo.attach('neutral-rim', { body: neutral, contentType: 'image/png' });
    expect(opticalDifference.rimPixels).toBeGreaterThan(100);
    expect(opticalDifference.centerPixels).toBeGreaterThan(100);
    expect(opticalDifference.rimMean).toBeGreaterThan(0.7);
    expect(opticalDifference.rimChangedFraction).toBeGreaterThan(0.05);
    expect(opticalDifference.rimMean).toBeGreaterThan(opticalDifference.centerMean * 1.3 + 0.2);

    await maps.evaluateAll((elements, scales) => {
      elements.forEach((element, index) => element.setAttribute('scale', String(scales[index])));
    }, scales);
    await page.locator('[data-test-glass-backdrop]').evaluate((element) => {
      (element as HTMLElement).style.backgroundPosition = '9px 0px';
    });
    const moved = await dock.screenshot({ animations: 'disabled' });
    const liveDifference = await comparePixels(page, refracted, moved, radius);
    expect(liveDifference.allMean).toBeGreaterThan(2);
    expect(liveDifference.rimMean).toBeGreaterThan(2);

    // The foreground must remain outside the optical filter. Backdrop refraction
    // bends what is behind the control; it must never blur or warp its label/icon.
    expect(await dock.evaluate((element) => getComputedStyle(element).filter)).toBe('none');
    for (const icon of await dock.locator('svg').all()) {
      expect(await icon.evaluate((element) => getComputedStyle(element).filter)).toBe('none');
    }

    const directory = new URL('../../../.test-runtime/ui/', import.meta.url);
    await mkdir(directory, { recursive: true });
    await writeFile(
      new URL(`liquid-refraction-${colorScheme}-${width}.json`, directory),
      JSON.stringify({ scales, opticalDifference, liveDifference }, null, 2),
    );
    await page.screenshot({
      path: fileURLToPath(new URL(`liquid-refraction-${colorScheme}-${width}.png`, directory)),
      animations: 'disabled',
    });
    await page.locator('[data-test-glass-backdrop]').evaluate((element) => element.remove());
    for (const preference of ['reduce-transparency', 'high-contrast']) {
      await page.locator('html').evaluate((element, preference) => {
        element.classList.remove('reduce-transparency', 'high-contrast');
        element.classList.add(preference);
      }, preference);
      await expect(dock).toHaveAttribute('data-glass-renderer', 'frosted');
      await expect(dock).toHaveCSS('backdrop-filter', 'none');
      await expect(dock).toBeEnabled();
    }
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`channel recombination preserves the real circular lens luminance with a ${colorScheme} system theme`, async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/');
    const home = page
      .getByRole('toolbar', { name: '主页操作', exact: true })
      .getByRole('button', { name: '编辑主页', exact: true });
    await expect(home).toHaveAttribute('data-glass-renderer', 'refractive');
    const filterId = (await home.getAttribute('data-glass-filter-id'))!;
    const filter = page.locator(`filter[id="${filterId}"]`);
    const referenceId = `test-neutral-reference-${colorScheme}`;
    await filter.evaluate((element, referenceId) => {
      for (const map of element.querySelectorAll('feDisplacementMap'))
        map.setAttribute('scale', '0');
      const reference = element.cloneNode(false) as SVGFilterElement;
      reference.id = referenceId;
      reference.removeAttribute('data-glass-filter');
      reference.append(element.querySelector('feImage')!.cloneNode(true));
      const displacement = element.querySelector('feDisplacementMap')!.cloneNode(true) as Element;
      displacement.setAttribute('result', 'neutral-source');
      reference.append(displacement);
      const blur = element.querySelector('feGaussianBlur')!.cloneNode(true) as Element;
      blur.setAttribute('in', 'neutral-source');
      reference.append(blur);
      element.parentElement!.append(reference);
    }, referenceId);
    const radius = await home.evaluate((element) => {
      const value = getComputedStyle(element).borderTopLeftRadius;
      const box = element.getBoundingClientRect();
      return value.includes('%')
        ? (Number.parseFloat(value) / 100) * Math.min(box.width, box.height)
        : Number.parseFloat(value);
    });
    const channels = await home.screenshot({ animations: 'disabled' });
    await home.evaluate(
      (element, { filterId, referenceId }) => {
        const filter = getComputedStyle(element).backdropFilter.replace(filterId, referenceId);
        (element as HTMLElement).style.setProperty('backdrop-filter', filter, 'important');
        (element as HTMLElement).style.setProperty('-webkit-backdrop-filter', filter, 'important');
      },
      { filterId, referenceId },
    );
    const reference = await home.screenshot({ animations: 'disabled' });
    const difference = await comparePixels(page, channels, reference, radius);
    await testInfo.attach('neutral-channel-comparison', {
      body: JSON.stringify(difference, null, 2),
      contentType: 'application/json',
    });
    await testInfo.attach('neutral-rgb', { body: channels, contentType: 'image/png' });
    await testInfo.attach('neutral-single-channel', { body: reference, contentType: 'image/png' });
    // A common alpha error makes an otherwise bright translucent ancestor turn
    // gray when three channel layers are composed. Equal zero displacement and
    // blur make a single SourceGraphic pass the photometric reference.
    expect(difference.allMean).toBeLessThan(1.5);
    expect(difference.rimMean).toBeLessThan(2);
    expect(difference.centerMean).toBeLessThan(1);
    const directory = new URL('../../../.test-runtime/ui/', import.meta.url);
    await mkdir(directory, { recursive: true });
    await writeFile(
      new URL(`liquid-channel-luminance-${colorScheme}.json`, directory),
      JSON.stringify(difference, null, 2),
    );
  });
}

test('glass motion responds to press, interruption and cancellation, then stops requesting frames', async ({
  page,
}) => {
  await instrumentAnimationFrames(page);
  await page.goto('/whiteboard');
  await expect(page.locator('.error-panel')).toBeVisible();
  const home = page.locator('.whiteboard-list-tools .button').last();
  await expect(home).toHaveAttribute('data-glass-motion', '');
  const bounds = (await home.boundingBox())!;
  const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await expect.poll(() => scaleOf(home)).toBeGreaterThan(1.02);
  expect(await scaleOf(home)).toBeLessThan(1.13);
  await page.mouse.up();
  await page.mouse.move(140, 100);
  await expect.poll(() => inlineTransform(home)).toBe('');
  await expectIdleFrames(page);

  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await expect.poll(() => scaleOf(home)).toBeGreaterThan(1.02);
  await home.dispatchEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', button: 0 });
  await expect.poll(() => inlineTransform(home)).toBe('');
  await page.mouse.move(140, 100);
  await page.mouse.up();
  await expectIdleFrames(page);

  await page.mouse.move(center.x, center.y);
  for (let index = 0; index < 4; index++) {
    await page.mouse.down();
    await page.mouse.move(center.x + (index % 2 ? -6 : 6), center.y);
    await page.mouse.up();
  }
  expect(await scaleOf(home)).toBeGreaterThanOrEqual(1);
  expect(await scaleOf(home)).toBeLessThan(1.13);
  await page.mouse.move(140, 100);
  await expect.poll(() => inlineTransform(home)).toBe('');
  await expectIdleFrames(page);
});

for (const kind of ['regular', 'floating'] as const) {
  test(`${kind} buttons keep their resting material on hover and show a moving halo only while held`, async ({
    page,
  }, testInfo) => {
    await page.goto(kind === 'regular' ? '/whiteboard' : '/');
    const button =
      kind === 'regular'
        ? page.locator('.whiteboard-list-tools .button').last()
        : page.locator('.floating-action-anchor button');
    const sheen = button.locator(':scope > [data-glass-sheen]');
    await expect(button).toHaveAttribute('data-glass-motion', '');
    await page.mouse.move(140, 100);
    const idle = await button.evaluate((element) => {
      const style = getComputedStyle(element);
      return { background: style.background, border: style.borderColor, shadow: style.boxShadow };
    });
    await expect(button).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.16)');
    await button.hover();
    await expect(sheen).toHaveCSS('opacity', '0');
    const hover = await button.evaluate((element) => {
      const style = getComputedStyle(element);
      return { background: style.background, border: style.borderColor, shadow: style.boxShadow };
    });
    expect(hover).toEqual(idle);
    const box = (await button.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect
      .poll(() => sheen.evaluate((element) => Number(getComputedStyle(element).opacity)))
      .toBeGreaterThan(0.7);
    expect(await button.evaluate((element) => getComputedStyle(element).background)).toBe(
      idle.background,
    );
    const from = await sheen.evaluate((element) => getComputedStyle(element).backgroundImage);
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.3, { steps: 4 });
    await expect
      .poll(() => sheen.evaluate((element) => getComputedStyle(element).backgroundImage))
      .not.toBe(from);
    if (kind === 'regular') {
      await expect
        .poll(() =>
          button.evaluate((element) => {
            const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
            return Math.abs(matrix.a - matrix.d);
          }),
        )
        .toBeGreaterThan(0.002);
      const pull = await button.evaluate((element) => {
        const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
        return Math.hypot(matrix.e, matrix.f);
      });
      expect(pull).toBeGreaterThan(0.3);
      expect(pull).toBeLessThan(4.4);
    }
    await testInfo.attach(`${kind}-held-halo`, {
      body: await button.screenshot(),
      contentType: 'image/png',
    });
    await page.mouse.up();
    // The pointer is deliberately left over the button. Hover must not retain
    // the pressure light after the release spring settles.
    await expect(sheen).toHaveCSS('opacity', '0');
    await expect.poll(() => inlineTransform(button)).toBe('');
    expect(await button.evaluate((element) => getComputedStyle(element).background)).toBe(
      idle.background,
    );
  });
}

test('motion preferences disable live transforms and reset an interrupted spring immediately', async ({
  page,
}) => {
  await page.setViewportSize({ width: 780, height: 600 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await instrumentAnimationFrames(page);
  await page.goto('/whiteboard');
  await expect(page.locator('.error-panel')).toBeVisible();
  const home = page.locator('.whiteboard-list-tools .button').last();
  await expect(home).toHaveAttribute('data-glass-motion', '');
  await expectIdleFrames(page);
  const before = await page.evaluate(() => window.__liquidRafProbe.snapshot());
  await home.hover();
  await page.mouse.down();
  expect(await inlineTransform(home)).toBe('');
  expect(await scaleOf(home)).toBe(1);
  await expect(home.locator(':scope > [data-glass-sheen]')).toHaveCSS('opacity', '1');
  await home.dispatchEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', button: 0 });
  await page.mouse.move(140, 100);
  await page.mouse.up();
  await expectIdleFrames(page);
  expect((await page.evaluate(() => window.__liquidRafProbe.snapshot())).fired).toBe(before.fired);

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await home.hover();
  await page.mouse.down();
  await expect.poll(() => scaleOf(home)).toBeGreaterThan(1.02);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => inlineTransform(home)).toBe('');
  expect(await scaleOf(home)).toBe(1);
  await expect(home.locator(':scope > [data-glass-sheen]')).toHaveCSS('opacity', '1');
  await page.mouse.move(140, 100);
  await page.mouse.up();
  await expectIdleFrames(page);
});

test('React action changes retain one optical layer per live control', async ({ page }) => {
  await page.goto('/');
  const dock = page.getByRole('toolbar', { name: '主页操作', exact: true });
  for (let iteration = 0; iteration < 3; iteration++) {
    await dock.getByRole('button', { name: '编辑主页', exact: true }).click();
    await expect(dock.getByRole('button', { name: '保存布局', exact: true })).toBeVisible();
    for (const control of await dock.getByRole('button').all()) {
      await expect(control.locator(':scope > [data-glass-rim]')).toHaveCount(1);
      await expect(control.locator(':scope > [data-glass-sheen]')).toHaveCount(1);
      await expect(control).toHaveAttribute('data-glass-motion', '');
      await expect(control).toHaveAttribute('data-glass-renderer', 'refractive');
    }
    const save = dock.getByRole('button', { name: '保存布局', exact: true });
    await save.click();
    // Browser preview intentionally rejects persistence. Its real busy→failure
    // render must still retain one layer; native suites verify successful saves.
    await expect(save).toBeEnabled();
    for (const control of await dock.getByRole('button').all()) {
      await expect(control.locator(':scope > [data-glass-rim]')).toHaveCount(1);
      await expect(control.locator(':scope > [data-glass-sheen]')).toHaveCount(1);
    }
    await page.locator('.sidebar a[href="/notes"]').click();
    await expect(page.getByRole('heading', { name: '笔记', exact: true })).toBeVisible();
    await page.locator('.sidebar a[href="/"]').click();
    await expect(dock.getByRole('button', { name: '编辑主页', exact: true })).toBeVisible();
  }
  // The toolbar is only a positioning container: every round button owns its
  // own live lens, and there must be no rectangular optical layer around them.
  await expect(dock.locator(':scope > [data-glass-rim]')).toHaveCount(0);
  await expect(dock.locator(':scope > [data-glass-sheen]')).toHaveCount(0);
});
