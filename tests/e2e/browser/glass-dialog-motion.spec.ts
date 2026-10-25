import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const artifacts = new URL(
  '../../../.test-runtime/glass-dialogs-regression/motion/',
  import.meta.url,
);
type MotionFrame = {
  time: number;
  phase: string;
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  contentWidth: number;
  contentHeight: number;
  contentScaleX: number;
  contentScaleY: number;
  contentOpacity: number;
};

async function subscriptionTrigger(page: Page) {
  await page.goto('/subscriptions');
  return page
    .getByRole('toolbar', { name: '订阅与开销操作', exact: true })
    .getByRole('button', { name: '添加订阅', exact: true });
}

async function armTrajectory(page: Page) {
  await page.evaluate(() => {
    const probe = window as unknown as { __dialogTrajectory: Promise<MotionFrame[]> };
    probe.__dialogTrajectory = new Promise((resolve) => {
      document.addEventListener(
        'pointerdown',
        () => {
          const start = performance.now();
          const frames: MotionFrame[] = [];
          let completeFrames = 0;
          const sample = (now: number) => {
            const shell = document.querySelector<HTMLElement>(
              '[data-islune-dialog][data-state="open"]',
            );
            const lens = shell?.querySelector<HTMLElement>(':scope > .dialog-lens');
            const content = shell?.querySelector<HTMLElement>(':scope > .dialog-interior');
            if (shell && lens && content) {
              const box = lens.getBoundingClientRect();
              const interior = content.getBoundingClientRect();
              const style = getComputedStyle(content);
              const matrix = new DOMMatrixReadOnly(
                style.transform === 'none' ? undefined : style.transform,
              );
              frames.push({
                time: now - start,
                phase: shell.dataset.dialogPhase ?? '',
                x: box.x,
                y: box.y,
                width: box.width,
                height: box.height,
                radius: parseFloat(getComputedStyle(lens).borderTopLeftRadius),
                contentWidth: interior.width,
                contentHeight: interior.height,
                contentScaleX: matrix.a,
                contentScaleY: matrix.d,
                contentOpacity: parseFloat(style.opacity),
              });
              completeFrames = shell.dataset.dialogPhase === 'open' ? completeFrames + 1 : 0;
            }
            if (now - start < 1500 && completeFrames < 6) requestAnimationFrame(sample);
            else resolve(frames);
          };
          requestAnimationFrame(sample);
        },
        { once: true, capture: true },
      );
    });
  });
}

async function trajectory(page: Page) {
  return page.evaluate(
    () => (window as unknown as { __dialogTrajectory: Promise<MotionFrame[]> }).__dialogTrajectory,
  );
}

async function emptyBackdrop(page: Page, striped = false) {
  await page.evaluate((striped) => {
    const backdrop = document.createElement('div');
    backdrop.dataset.dialogTestBackdrop = '';
    Object.assign(backdrop.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '89',
      pointerEvents: 'none',
      background: '#fff',
    });
    if (striped) {
      backdrop.style.backgroundImage =
        'repeating-conic-gradient(#062b42 0 25%, #f6f8ff 0 50%, #00c9d8 0 75%, #e74569 0 100%)';
      // Broad color transitions survive the 12px diffusion. Fine checker text
      // should disappear; it cannot serve as the refraction contrast probe.
      backdrop.style.backgroundSize = '72px 72px';
    }
    document.body.append(backdrop);
  }, striped);
}

async function compareRim(
  page: Page,
  first: Buffer,
  second: Buffer,
  radius: number,
  tiles: { x: number; y: number; width: number; height: number }[],
) {
  return page.evaluate(
    async ({ first, second, radius, tiles }) => {
      const decode = async (base64: string) => {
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
      };
      const a = await decode(first),
        b = await decode(second);
      if (a.width !== b.width || a.height !== b.height)
        throw new Error('Lens geometry changed during optical A/B sampling');
      let rim = 0,
        center = 0,
        rimCount = 0,
        centerCount = 0,
        changed = 0;
      const pieces = tiles.map(() => ({ sum: 0, count: 0, changed: 0 }));
      for (let y = 0; y < a.height; y++)
        for (let x = 0; x < a.width; x++) {
          const qx = Math.abs(x + 0.5 - a.width / 2) - (a.width / 2 - radius),
            qy = Math.abs(y + 0.5 - a.height / 2) - (a.height / 2 - radius);
          const distance = -(
            Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
            Math.min(Math.max(qx, qy), 0) -
            radius
          );
          if (distance < 2) continue;
          const offset = (y * a.width + x) * 4;
          const difference =
            (Math.abs(a.data[offset]! - b.data[offset]!) +
              Math.abs(a.data[offset + 1]! - b.data[offset + 1]!) +
              Math.abs(a.data[offset + 2]! - b.data[offset + 2]!)) /
            3;
          if (distance <= 12) {
            rim += difference;
            rimCount++;
            if (difference > 2) changed++;
            tiles.forEach((tile, index) => {
              if (
                x + 0.5 >= tile.x &&
                x + 0.5 < tile.x + tile.width &&
                y + 0.5 >= tile.y &&
                y + 0.5 < tile.y + tile.height
              ) {
                pieces[index]!.sum += difference;
                pieces[index]!.count++;
                if (difference > 2) pieces[index]!.changed++;
              }
            });
          } else if (distance >= 20) {
            center += difference;
            centerCount++;
          }
        }
      return {
        rimMean: rim / rimCount,
        centerMean: center / centerCount,
        rimChangedFraction: changed / rimCount,
        rimPixels: rimCount,
        centerPixels: centerCount,
        pieces: pieces.map((piece) => ({
          pixels: piece.count,
          mean: piece.sum / Math.max(1, piece.count),
          changedFraction: piece.changed / Math.max(1, piece.count),
        })),
      };
    },
    { first: first.toString('base64'), second: second.toString('base64'), radius, tiles },
  );
}

async function expectBorderless(button: Locator) {
  const material = await button.evaluate((element) => {
    const style = getComputedStyle(element);
    const pixel = document.createElement('canvas');
    pixel.width = pixel.height = 1;
    const context = pixel.getContext('2d')!;
    context.fillStyle = style.borderTopColor;
    context.fillRect(0, 0, 1, 1);
    const rim = element.querySelector('[data-glass-rim]');
    return {
      borderWidth: parseFloat(style.borderTopWidth),
      borderAlpha: context.getImageData(0, 0, 1, 1).data[3],
      rimVisible: rim
        ? getComputedStyle(rim).display !== 'none' && parseFloat(getComputedStyle(rim).opacity) > 0
        : false,
    };
  });
  expect(material.borderWidth === 0 || material.borderAlpha === 0).toBe(true);
  expect(material.rimVisible).toBe(false);
}

test('a visible round droplet rises, stretches into the panel and settles without scaling its content', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const trigger = await subscriptionTrigger(page);
  await emptyBackdrop(page);
  const capture = await page.context().newCDPSession(page);
  await armTrajectory(page);
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '添加订阅', exact: true });
  const lens = dialog.locator('.dialog-lens');
  // First observe an uninterrupted run with no screenshots, pointer movement,
  // or driver geometry requests interleaved with the animation.
  const frames = await trajectory(page);
  const gaps = frames.slice(1).map((frame, index) => frame.time - frames[index]!.time);
  const timing = {
    frames: frames.length,
    maxGap: Math.max(...gaps),
    gapsOver50ms: gaps.filter((gap) => gap > 50),
  };
  await mkdir(artifacts, { recursive: true });
  await writeFile(new URL('dialog-trajectory.json', artifacts), JSON.stringify(frames, null, 2));
  await writeFile(new URL('dialog-timing.json', artifacts), JSON.stringify(timing, null, 2));
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  // A second opening provides the short-phase pixel evidence independently.
  await trigger.click();
  await expect
    .poll(
      async () =>
        lens.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return (
            box.width >= 44 && box.width < 110 && box.y >= 4 && box.y + box.height < innerHeight - 4
          );
        }),
      { intervals: [5, 10, 10, 10] },
    )
    .toBe(true);
  const before = (await lens.boundingBox())!;
  // The ordinary screenshot API waits for fonts/layout and can miss this short
  // physical phase. Capture the actual composited Chromium frame immediately.
  const { data } = await capture.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: false,
  });
  const rising = Buffer.from(data, 'base64');
  const after = (await lens.boundingBox())!;
  await capture.detach();
  await writeFile(new URL('dialog-rising.png', artifacts), rising);
  expect(before.width).toBeLessThan(110);
  expect(frames.filter((frame) => frame.phase === 'rising').length).toBeGreaterThanOrEqual(2);
  expect(frames.filter((frame) => frame.phase === 'morphing').length).toBeGreaterThanOrEqual(3);
  expect(
    Math.min(...frames.filter((frame) => frame.phase === 'rising').map((frame) => frame.y)),
  ).toBeGreaterThan(page.viewportSize()!.height / 2 - 100);
  const round = frames.filter((frame) => frame.width >= 45 && frame.width < 110);
  expect(round.length).toBeGreaterThanOrEqual(2);
  expect(
    Math.max(...round.map((frame) => frame.y)) - Math.min(...round.map((frame) => frame.y)),
  ).toBeGreaterThan(100);
  expect(round.some((frame) => frame.radius >= Math.min(frame.width, frame.height) * 0.35)).toBe(
    true,
  );
  const final = frames.at(-1)!;
  expect(Math.max(...frames.map((frame) => frame.width))).toBeGreaterThan(final.width + 1);
  expect(final.width).toBeGreaterThan(round[0]!.width * 3);
  const contentFrames = frames.filter(
    (frame) => frame.phase === 'morphing' || frame.phase === 'open',
  );
  expect(
    Math.max(...contentFrames.map((frame) => frame.contentWidth)) -
      Math.min(...contentFrames.map((frame) => frame.contentWidth)),
  ).toBeLessThan(1);
  expect(
    contentFrames.every(
      (frame) =>
        Math.abs(frame.contentScaleX - 1) < 0.001 && Math.abs(frame.contentScaleY - 1) < 0.001,
    ),
  ).toBe(true);
  // On a white test backdrop the overlay is uniformly gray. Detect the actual
  // brighter rounded material in the captured flight region, rather than only
  // accepting a phase attribute or invisible geometry.
  const painted = await page.evaluate(
    async ({ image }) => {
      const bitmap = await createImageBitmap(
        new Blob([Uint8Array.from(atob(image), (c) => c.charCodeAt(0))], { type: 'image/png' }),
      );
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const outsideOffset = (5 * canvas.width + 5) * 4;
      const outside =
        (data[outsideOffset]! + data[outsideOffset + 1]! + data[outsideOffset + 2]!) / 3;
      let count = 0;
      let left = canvas.width,
        right = 0,
        top = canvas.height,
        bottom = 0;
      for (let y = 8; y < canvas.height - 8; y++)
        for (let x = 8; x < canvas.width - 8; x++) {
          const i = (y * canvas.width + x) * 4;
          if ((data[i]! + data[i + 1]! + data[i + 2]!) / 3 > outside + 3) {
            count++;
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        }
      const width = right - left + 1,
        height = bottom - top + 1;
      return { count, outside, width, height, density: count / (width * height) };
    },
    { image: rising.toString('base64'), before, after },
  );
  await writeFile(
    new URL('dialog-rising-pixels.json', artifacts),
    JSON.stringify({ painted, sampledBefore: before, sampledAfter: after }, null, 2),
  );
  expect(painted.count).toBeGreaterThan(300);
  expect(painted.width).toBeGreaterThanOrEqual(44);
  expect(painted.width).toBeLessThan(110);
  expect(painted.height).toBeGreaterThanOrEqual(44);
  expect(painted.height).toBeLessThan(110);
  expect(painted.width / painted.height).toBeGreaterThan(0.6);
  expect(painted.width / painted.height).toBeLessThan(1.7);
  expect(painted.density).toBeGreaterThan(0.5);
  expect(painted.density).toBeLessThan(0.9);
  await expect(dialog).toHaveAttribute('data-dialog-phase', 'open');
});

test('the ordinary dialog lens visibly refracts its backdrop at the edge while text remains outside the filter', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const trigger = await subscriptionTrigger(page);
  await emptyBackdrop(page, true);
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '添加订阅', exact: true });
  await expect(dialog).toHaveAttribute('data-dialog-phase', 'open');
  const lens = dialog.locator('.dialog-lens');
  await expect(lens).toHaveAttribute('data-glass-renderer', 'tiled');
  const ids = (await lens.getAttribute('data-glass-filter-ids'))!.trim().split(/\s+/);
  expect(ids.length).toBeGreaterThan(0);
  const tileRectangles = await lens.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return Array.from(element.querySelectorAll('[data-glass-tile]'))
      .map((tile) => {
        const rect = tile.getBoundingClientRect();
        return { x: rect.x - box.x, y: rect.y - box.y, width: rect.width, height: rect.height };
      })
      .filter((rect) => rect.width > 0 && rect.height > 0);
  });
  expect(ids).toHaveLength(tileRectangles.length);
  const maps = page.locator(
    ids.map((id) => `filter[id="${id}"] feDisplacementMap[data-refraction]`).join(','),
  );
  await expect(maps).toHaveCount(ids.length * 3);
  const scales = await maps.evaluateAll((elements) =>
    elements.map((element) => Number(element.getAttribute('scale'))),
  );
  const radius = await lens.evaluate((element) =>
    parseFloat(getComputedStyle(element).borderTopLeftRadius),
  );
  const before = (await lens.boundingBox())!;
  const refracted = await lens.screenshot({ animations: 'disabled' });
  await maps.evaluateAll((elements) =>
    elements.forEach((element) => element.setAttribute('scale', '0')),
  );
  const neutral = await lens.screenshot({ animations: 'disabled' });
  const after = (await lens.boundingBox())!;
  expect(
    Math.abs(before.width - after.width) + Math.abs(before.height - after.height),
  ).toBeLessThan(0.1);
  const difference = await compareRim(page, refracted, neutral, radius, tileRectangles);
  // Backdrop diffusion must soften real pixels, while the sibling form stays
  // unfiltered. Hide only the form to measure the optical center.
  const interior = dialog.locator('.dialog-interior');
  await interior.evaluate((element) => (element.style.visibility = 'hidden'));
  const softenedBackdrop = await lens.screenshot({ animations: 'disabled' });
  await lens.evaluate((element) => element.style.setProperty('--dialog-backdrop-blur', '0px'));
  const sharpBackdrop = await lens.screenshot({ animations: 'disabled' });
  await lens.evaluate((element) => element.style.removeProperty('--dialog-backdrop-blur'));
  await interior.evaluate((element) => element.style.removeProperty('visibility'));
  const softening = await compareRim(page, softenedBackdrop, sharpBackdrop, radius, tileRectangles);
  expect(softening.centerMean).toBeGreaterThan(2);
  // At zero displacement all edge outputs must match one continuous source.
  // Compare their actual shared boundaries to a full-size neutral filter using
  // the same blur, saturation and stacking position. Guard/input overlap must
  // never become an overlapping painted edge or a dark seam.
  const referenceSetup = await lens.evaluate((element, firstId) => {
    const box = element.getBoundingClientRect();
    const outputs = Array.from(element.querySelectorAll<HTMLElement>(':scope > [data-glass-tile]'));
    const rectangles = outputs
      .map((output) => {
        const rect = output.getBoundingClientRect();
        return { x: rect.x - box.x, y: rect.y - box.y, width: rect.width, height: rect.height };
      })
      .filter((rect) => rect.width > 0 && rect.height > 0);
    const first = document.getElementById(firstId)!;
    const filter = first.cloneNode(false) as SVGFilterElement;
    filter.id = 'test-dialog-neutral-reference';
    for (const [key, value] of Object.entries({ x: 0, y: 0, width: box.width, height: box.height }))
      filter.setAttribute(key, String(value));
    filter.removeAttribute('data-glass-filter');
    const blur = first.querySelector('feGaussianBlur')!.cloneNode(true) as SVGElement;
    for (const [key, value] of Object.entries({ x: 0, y: 0, width: box.width, height: box.height }))
      blur.setAttribute(key, String(value));
    blur.setAttribute('in', 'SourceGraphic');
    filter.append(blur);
    first.parentElement!.append(filter);
    outputs.forEach((output) => output.style.setProperty('visibility', 'hidden'));
    const reference = document.createElement('span');
    reference.dataset.testDialogNeutral = '';
    reference.style.cssText =
      'position:absolute;inset:0;pointer-events:none;border-radius:inherit;background:transparent;z-index:-2';
    const surface = outputs[0]!.querySelector<HTMLElement>('[data-glass-tile-surface]')!;
    const material = getComputedStyle(surface).backdropFilter.replace(firstId, filter.id);
    reference.style.backdropFilter = material;
    reference.style.setProperty('-webkit-backdrop-filter', material);
    element.append(reference);
    return { rectangles };
  }, ids[0]!);
  const singleNeutral = await lens.screenshot({ animations: 'disabled' });
  await lens.evaluate((element) => {
    element.querySelector('[data-test-dialog-neutral]')?.remove();
    document.getElementById('test-dialog-neutral-reference')?.remove();
    element
      .querySelectorAll<HTMLElement>(':scope > [data-glass-tile]')
      .forEach((output) => output.style.removeProperty('visibility'));
  });
  const seams = await page.evaluate(
    async ({ first, second, rectangles, radius }) => {
      const decode = async (base64: string) => {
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
      };
      const a = await decode(first),
        b = await decode(second);
      const joins: { vertical: boolean; at: number; from: number; to: number }[] = [];
      for (let i = 0; i < rectangles.length; i++)
        for (let j = i + 1; j < rectangles.length; j++) {
          const first = rectangles[i]!,
            second = rectangles[j]!;
          for (const [left, right] of [
            [first, second],
            [second, first],
          ] as const) {
            const fromY = Math.max(left.y, right.y),
              toY = Math.min(left.y + left.height, right.y + right.height);
            if (Math.abs(left.x + left.width - right.x) < 0.5 && toY - fromY > 2)
              joins.push({ vertical: true, at: right.x, from: fromY, to: toY });
            const fromX = Math.max(left.x, right.x),
              toX = Math.min(left.x + left.width, right.x + right.width);
            if (Math.abs(left.y + left.height - right.y) < 0.5 && toX - fromX > 2)
              joins.push({ vertical: false, at: right.y, from: fromX, to: toX });
          }
        }
      let pixels = 0,
        total = 0,
        changed = 0;
      for (let y = 2; y < a.height - 2; y++)
        for (let x = 2; x < a.width - 2; x++) {
          if (
            !joins.some((join) =>
              join.vertical
                ? Math.abs(x + 0.5 - join.at) <= 2 && y >= join.from && y <= join.to
                : Math.abs(y + 0.5 - join.at) <= 2 && x >= join.from && x <= join.to,
            )
          )
            continue;
          const qx = Math.abs(x + 0.5 - a.width / 2) - (a.width / 2 - radius),
            qy = Math.abs(y + 0.5 - a.height / 2) - (a.height / 2 - radius);
          const distance = -(
            Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
            Math.min(Math.max(qx, qy), 0) -
            radius
          );
          if (distance < 2) continue;
          const offset = (y * a.width + x) * 4;
          const difference =
            (Math.abs(a.data[offset]! - b.data[offset]!) +
              Math.abs(a.data[offset + 1]! - b.data[offset + 1]!) +
              Math.abs(a.data[offset + 2]! - b.data[offset + 2]!)) /
            3;
          pixels++;
          total += difference;
          if (difference > 3) changed++;
        }
      return {
        joins,
        pixels,
        mean: total / Math.max(1, pixels),
        changedFraction: changed / Math.max(1, pixels),
      };
    },
    {
      first: neutral.toString('base64'),
      second: singleNeutral.toString('base64'),
      rectangles: referenceSetup.rectangles,
      radius,
    },
  );
  await maps.evaluateAll(
    (elements, scales) =>
      elements.forEach((element, index) => element.setAttribute('scale', String(scales[index]))),
    scales,
  );
  await mkdir(artifacts, { recursive: true });
  await writeFile(
    new URL('dialog-refraction.json', artifacts),
    JSON.stringify({ ids, scales, difference, softening, seams, before, after }, null, 2),
  );
  await writeFile(new URL('dialog-refracted.png', artifacts), refracted);
  await writeFile(new URL('dialog-neutral.png', artifacts), neutral);
  await writeFile(new URL('dialog-neutral-single-reference.png', artifacts), singleNeutral);
  await writeFile(new URL('dialog-backdrop-softened.png', artifacts), softenedBackdrop);
  await writeFile(new URL('dialog-backdrop-sharp.png', artifacts), sharpBackdrop);
  expect(difference.rimPixels).toBeGreaterThan(100);
  expect(difference.centerPixels).toBeGreaterThan(100);
  expect(difference.rimMean).toBeGreaterThan(0.7);
  expect(difference.rimChangedFraction).toBeGreaterThan(0.05);
  expect(difference.rimMean).toBeGreaterThan(difference.centerMean * 1.3 + 0.2);
  for (const piece of difference.pieces) {
    expect(piece.pixels).toBeGreaterThan(20);
    expect(piece.mean).toBeGreaterThan(0.7);
    expect(piece.changedFraction).toBeGreaterThan(0.05);
  }
  expect(seams.joins.length).toBeGreaterThanOrEqual(4);
  expect(seams.pixels).toBeGreaterThan(100);
  expect(seams.mean).toBeLessThan(2);
  expect(seams.changedFraction).toBeLessThan(0.05);
  await expect(dialog.locator('.dialog-interior')).toHaveCSS('filter', 'none');
  await expect(dialog.getByRole('heading', { name: '添加订阅', exact: true })).toHaveCSS(
    'filter',
    'none',
  );
});

test('flight can be dismissed and reopened, and a running reduced-motion change immediately presents the final panel', async ({
  page,
}) => {
  await page.setViewportSize({ width: 780, height: 600 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const trigger = await subscriptionTrigger(page);
  await trigger.click();
  let dialog = page.getByRole('dialog', { name: '添加订阅', exact: true });
  await expect(dialog).toHaveAttribute('data-dialog-phase', /rising|morphing/);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  dialog = page.getByRole('dialog', { name: '添加订阅', exact: true });
  await expect(dialog).toHaveAttribute('data-dialog-phase', /rising|morphing/);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(dialog).toHaveAttribute('data-dialog-phase', 'open');
  const geometry = await dialog.evaluate((element) => {
    const lens = element.querySelector('.dialog-lens')!;
    const interior = element.querySelector('.dialog-interior')!;
    const a = lens.getBoundingClientRect(),
      b = interior.getBoundingClientRect();
    return {
      difference:
        Math.abs(a.width - b.width) +
        Math.abs(a.height - b.height) +
        Math.abs(a.x - b.x) +
        Math.abs(a.y - b.y),
      radius: parseFloat(getComputedStyle(lens).borderTopLeftRadius),
    };
  });
  expect(geometry.difference).toBeLessThan(1);
  expect(geometry.radius).toBeGreaterThanOrEqual(36);
  await expect(page.locator('.dialog-lens')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('.dialog-lens')).toHaveCount(0);
  await trigger.click();
  await expect(page.getByRole('dialog', { name: '添加订阅', exact: true })).toHaveAttribute(
    'data-dialog-phase',
    'open',
  );
});

test('footer pills stay borderless and held circular light brightens the blue material without a white film', async ({
  page,
}) => {
  const trigger = await subscriptionTrigger(page);
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '添加订阅', exact: true });
  await expect(dialog).toHaveAttribute('data-dialog-phase', 'open');
  await dialog.getByRole('textbox', { name: '服务名称', exact: true }).fill('光点像素检查');
  const primary = dialog.getByRole('button', { name: '保存订阅', exact: true });
  const sheen = primary.locator(':scope > [data-glass-sheen]');
  await expectBorderless(primary);
  await primary.hover();
  await expect(sheen).toHaveCSS('opacity', '0');
  const box = (await primary.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.5);
  await page.mouse.down();
  await expect
    .poll(() => sheen.evaluate((element) => parseFloat(getComputedStyle(element).opacity)))
    .toBeGreaterThan(0.7);
  await expectBorderless(primary);
  await primary.evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        let stable = 0,
          last = element.getBoundingClientRect();
        const start = performance.now();
        const sample = () => {
          const box = element.getBoundingClientRect();
          stable =
            Math.abs(box.x - last.x) +
              Math.abs(box.y - last.y) +
              Math.abs(box.width - last.width) +
              Math.abs(box.height - last.height) <
            0.01
              ? stable + 1
              : 0;
          last = box;
          if (stable >= 5 || performance.now() - start > 1800) resolve();
          else requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }),
  );
  const light = await sheen.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      mask: style.maskImage,
      filter: style.backdropFilter,
    };
  });
  expect(light.background).toBe('rgba(0, 0, 0, 0)');
  // Chromium omits the redundant `circle` keyword for a single pixel radius.
  expect(light.mask).toMatch(/^radial-gradient\((?:circle\s+)?[\d.]+px\s+at/);
  expect(light.filter).toMatch(/brightness\(/);
  const held = await primary.screenshot({ animations: 'disabled' });
  await sheen.evaluate((element) =>
    (element as HTMLElement).style.setProperty('visibility', 'hidden', 'important'),
  );
  const neutral = await primary.screenshot({ animations: 'disabled' });
  await sheen.evaluate((element) => (element as HTMLElement).style.removeProperty('visibility'));
  const difference = await page.evaluate(
    async ({ held, neutral }) => {
      const decode = async (base64: string) => {
        const image = await createImageBitmap(
          new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/png' }),
        );
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 0, 0);
        image.close();
        return context.getImageData(0, 0, canvas.width, canvas.height);
      };
      const a = await decode(held),
        b = await decode(neutral);
      if (a.width !== b.width || a.height !== b.height)
        throw new Error('Pressed geometry did not settle');
      let blue = 0,
        changed = 0,
        gain = 0,
        redLift = 0;
      for (let y = 5; y < a.height - 5; y++)
        for (let x = 5; x < a.width - 5; x++) {
          const i = (y * a.width + x) * 4;
          if (
            b.data[i]! > 80 ||
            b.data[i + 1]! < 40 ||
            b.data[i + 1]! > 170 ||
            b.data[i + 2]! < 150
          )
            continue;
          blue++;
          const increase =
            (a.data[i]! -
              b.data[i]! +
              a.data[i + 1]! -
              b.data[i + 1]! +
              a.data[i + 2]! -
              b.data[i + 2]!) /
            3;
          if (increase > 1) {
            changed++;
            gain += increase;
            redLift += Math.max(0, a.data[i]! - b.data[i]!) / Math.max(1, 255 - b.data[i]!);
          }
        }
      return {
        blue,
        changed,
        fraction: changed / blue,
        gain: gain / Math.max(1, changed),
        redLiftFraction: redLift / Math.max(1, changed),
      };
    },
    { held: held.toString('base64'), neutral: neutral.toString('base64') },
  );
  await mkdir(artifacts, { recursive: true });
  await writeFile(
    new URL('footer-held-light.json', artifacts),
    JSON.stringify({ light, difference }, null, 2),
  );
  await writeFile(new URL('footer-held-light.png', artifacts), held);
  await writeFile(new URL('footer-neutral-light.png', artifacts), neutral);
  expect(difference.blue).toBeGreaterThan(100);
  expect(difference.fraction).toBeGreaterThan(0.02);
  expect(difference.gain).toBeGreaterThan(1);
  expect(difference.redLiftFraction).toBeLessThan(0.36);
  const previousMask = await sheen.evaluate((element) => getComputedStyle(element).maskImage);
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.45, { steps: 4 });
  await expect
    .poll(() => sheen.evaluate((element) => getComputedStyle(element).maskImage))
    .not.toBe(previousMask);
  await page.mouse.up();
  await expect(sheen).toHaveCSS('opacity', '0');
  await expectBorderless(primary);
});
