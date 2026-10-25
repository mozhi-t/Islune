import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeOnboarding, navigate } from './helpers.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
// Page actions now have separate round lenses. Measure the actual live button,
// preserving the existing pixel-level rim, center and moving-backdrop assertions.
const dockSelector =
  '[role="toolbar"][aria-label="主页操作"] button[aria-label="编辑主页"][data-glass-renderer="refractive"]';
const homeSelector = '.whiteboard-list-tools .button:last-child';

async function paintFrames() {
  await browser.execute(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
}

async function opticalMaterial(selector = dockSelector) {
  await $(selector).waitForDisplayed();
  return browser.execute(async (selector) => {
    const element = document.querySelector(selector);
    const filterId = element?.getAttribute('data-glass-filter-id');
    const filterIds = (element?.getAttribute('data-glass-filter-ids') ?? filterId ?? '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const filters = filterIds.map((id) => document.getElementById(id));
    if (!element || !filters.length || filters.some((filter) => !filter))
      return { failure: 'The live surface has no registered SVG lens' };
    const maps = filters.flatMap((filter) => [
      ...filter.querySelectorAll('feDisplacementMap[data-refraction]'),
    ]);
    const scales = maps.map((map) => Number(map.getAttribute('scale')));
    const images = filters.flatMap((filter) => [...filter.querySelectorAll('feImage')]);
    const loaded = await Promise.all(
      images.map(
        (image) =>
          new Promise((resolve) => {
            const bitmap = new Image();
            const timeout = setTimeout(() => resolve(false), 5000);
            bitmap.onload = () => {
              clearTimeout(timeout);
              resolve(bitmap.naturalWidth > 0 && bitmap.naturalHeight > 0);
            };
            bitmap.onerror = () => {
              clearTimeout(timeout);
              resolve(false);
            };
            bitmap.src = image.getAttribute('href') ?? '';
          }),
      ),
    );
    const { x, y, width, height } = element.getBoundingClientRect();
    const corner = getComputedStyle(element).borderTopLeftRadius;
    return {
      filterId,
      filterIds,
      scales,
      images: images.length,
      loaded: loaded.every(Boolean),
      bounds: { x, y, width, height },
      radius: corner.includes('%')
        ? (Number.parseFloat(corner) / 100) * Math.min(width, height)
        : Number.parseFloat(corner),
      viewportWidth: innerWidth,
      foregroundFilters: [element, ...element.querySelectorAll('button, button svg')].map(
        (foreground) => getComputedStyle(foreground).filter,
      ),
    };
  }, selector);
}

async function setRefraction(filterId, scales) {
  await browser.execute(
    ({ filterId, scales }) => {
      const ids = Array.isArray(filterId) ? filterId : [filterId];
      const maps = ids.flatMap((id) => [
        ...(document.getElementById(id)?.querySelectorAll('feDisplacementMap[data-refraction]') ??
          []),
      ]);
      maps.forEach((map, index) => map.setAttribute('scale', String(scales[index])));
    },
    { filterId, scales },
  );
  await paintFrames();
}

// WebDriver captures the WebView viewport, rather than the element screenshot
// Playwright supplies. Decode and crop inside the real WebView without adding a
// screenshot dependency or reading the application's private database/files.
async function compareDockPixels(first, second, geometry) {
  return browser.execute(
    async ({ first, second, bounds, radius, viewportWidth }) => {
      async function crop(base64) {
        const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const scale = bitmap.width / viewportWidth;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(bounds.width * scale);
        canvas.height = Math.round(bounds.height * scale);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('A Canvas2D context is required for pixel verification');
        context.drawImage(
          bitmap,
          bounds.x * scale,
          bounds.y * scale,
          bounds.width * scale,
          bounds.height * scale,
          0,
          0,
          canvas.width,
          canvas.height,
        );
        bitmap.close();
        return { pixels: context.getImageData(0, 0, canvas.width, canvas.height), scale };
      }
      const a = await crop(first);
      const b = await crop(second);
      if (a.pixels.width !== b.pixels.width || a.pixels.height !== b.pixels.height)
        throw new Error('The real glass geometry changed between optical samples');
      const total = { rim: 0, center: 0, all: 0, changed: 0 };
      const count = { rim: 0, center: 0, all: 0 };
      for (let y = 0; y < a.pixels.height; y++) {
        for (let x = 0; x < a.pixels.width; x++) {
          const cssX = (x + 0.5) / a.scale;
          const cssY = (y + 0.5) / a.scale;
          const qx = Math.abs(cssX - bounds.width / 2) - (bounds.width / 2 - radius);
          const qy = Math.abs(cssY - bounds.height / 2) - (bounds.height / 2 - radius);
          const distance = -(
            Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
            Math.min(Math.max(qx, qy), 0) -
            radius
          );
          if (distance < 2) continue;
          const offset = (y * a.pixels.width + x) * 4;
          let difference = 0;
          for (let channel = 0; channel < 3; channel++)
            difference += Math.abs(
              a.pixels.data[offset + channel] - b.pixels.data[offset + channel],
            );
          difference /= 3;
          total.all += difference;
          count.all++;
          if (distance <= 12) {
            total.rim += difference;
            count.rim++;
            if (difference > 2) total.changed++;
          } else if (distance >= Math.min(20, bounds.height * 0.35)) {
            total.center += difference;
            count.center++;
          }
        }
      }
      return {
        rimMean: total.rim / count.rim,
        centerMean: total.center / count.center,
        allMean: total.all / count.all,
        rimChangedFraction: total.changed / count.rim,
        rimPixels: count.rim,
        centerPixels: count.center,
        bitmapScale: a.scale,
      };
    },
    { first, second, ...geometry },
  );
}

async function saveEvidence(name, base64) {
  await mkdir(join(root, 'test-results/native'), { recursive: true });
  await writeFile(join(root, 'test-results/native', name), Buffer.from(base64, 'base64'));
}

describe('real WebView2 liquid glass optics and motion', () => {
  beforeEach(async () => {
    // This verifies data_info's .test-runtime/native-* path before onboarding
    // writes or DOM interaction. Never target an installed release application.
    await completeOnboarding();
    await navigate('/');
  });

  it('refracts live DOM at the rim under the desktop CSP while preserving foreground icons', async () => {
    await browser.performActions([
      {
        type: 'pointer',
        id: 'glass-optics-mouse',
        parameters: { pointerType: 'mouse' },
        actions: [{ type: 'pointerMove', duration: 0, origin: 'viewport', x: 140, y: 100 }],
      },
    ]);
    await browser.releaseActions();
    const material = await opticalMaterial();
    assert.equal(material.failure, undefined);
    assert.equal(material.scales.length, 3, 'All three RGB refraction paths must exist');
    assert.equal(
      new Set(material.scales).size,
      3,
      'RGB paths must have distinct dispersion scales',
    );
    assert.ok(material.scales.every((scale) => Number.isFinite(scale) && scale > 0));
    assert.ok(material.images > 0 && material.loaded, 'The actual lens map must decode under CSP');
    assert.ok(material.foregroundFilters.every((filter) => filter === 'none'));
    await saveEvidence('liquid-glass-clear-rest-real.png', await browser.takeScreenshot());
    try {
      await browser.execute(() => {
        const backdrop = document.createElement('div');
        backdrop.dataset.nativeGlassBackdrop = '';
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
      await paintFrames();
      const refracted = await browser.takeScreenshot();
      await saveEvidence('liquid-glass-real.png', refracted);
      const clearBackground = await browser.execute((selector) => {
        const element = document.querySelector(selector);
        const background = getComputedStyle(element).backgroundColor;
        element.style.background = 'rgb(255 255 255 / 72%)';
        return background;
      }, dockSelector);
      assert.match(clearBackground, /^rgba\(255,\s*255,\s*255,\s*0\.16\)$/);
      await paintFrames();
      const previousWhiteFilm = await browser.takeScreenshot();
      await browser.execute(
        (selector) => document.querySelector(selector).style.removeProperty('background'),
        dockSelector,
      );
      await paintFrames();
      const filmDifference = await compareDockPixels(refracted, previousWhiteFilm, material);
      console.log(`Native clear surface vs former white film: ${JSON.stringify(filmDifference)}`);
      assert.ok(
        filmDifference.centerMean > 10,
        'The idle lens must reveal the backdrop rather than retain the old white film',
      );
      await setRefraction(material.filterId, [0, 0, 0]);
      const neutral = await browser.takeScreenshot();
      const optical = await compareDockPixels(refracted, neutral, material);
      console.log(`Native liquid glass rim difference: ${JSON.stringify(optical)}`);
      assert.ok(optical.rimPixels > 100 && optical.centerPixels > 100);
      assert.ok(optical.rimMean > 0.7, 'The actual backdrop must bend when RGB lens scales change');
      assert.ok(
        optical.rimChangedFraction > 0.05,
        'The visible effect must cover a meaningful rim',
      );
      assert.ok(
        optical.rimMean > optical.centerMean * 1.3 + 0.2,
        'Refraction must primarily change the lens rim rather than blur the foreground',
      );
      await setRefraction(material.filterId, material.scales);
      await browser.execute(() => {
        document.querySelector('[data-native-glass-backdrop]').style.backgroundPosition = '9px 0px';
      });
      await paintFrames();
      const moved = await browser.takeScreenshot();
      const live = await compareDockPixels(refracted, moved, material);
      assert.ok(live.allMean > 2 && live.rimMean > 2, 'The lens must follow current DOM content');
    } finally {
      await setRefraction(material.filterId, material.scales);
      await browser.execute(() => document.querySelector('[data-native-glass-backdrop]')?.remove());
      await paintFrames();
    }
  });

  it('loads every dialog rim tile under the desktop CSP and visibly refracts the real backdrop', async () => {
    await navigate('/calendar');
    await browser.execute(() => {
      window.__nativeDialogFrames = new Promise((resolve) => {
        document.addEventListener(
          'pointerdown',
          () => {
            const start = performance.now();
            const frames = [];
            let openFrames = 0;
            const sample = (now) => {
              const phase =
                document.querySelector('[data-islune-dialog][data-state="open"]')?.dataset
                  .dialogPhase ?? '';
              frames.push({ time: now - start, phase });
              openFrames = phase === 'open' ? openFrames + 1 : 0;
              if (now - start < 3500 && openFrames < 1) requestAnimationFrame(sample);
              else resolve(frames);
            };
            requestAnimationFrame(sample);
          },
          { once: true, capture: true },
        );
      });
    });
    await $('[role="toolbar"][aria-label="日程与任务操作"] button[aria-label="新建任务"]').click();
    // Observe native rAF before screenshots or per-frame geometry reads.
    const frames = await browser.execute(() => window.__nativeDialogFrames);
    const gaps = frames
      .slice(1)
      .flatMap((frame, index) =>
        frames[index].phase === 'morphing' ? [frame.time - frames[index].time] : [],
      );
    const ordered = [...gaps].sort((a, b) => a - b);
    const timing = {
      frames,
      morphing: {
        count: gaps.length,
        median: ordered[Math.floor(ordered.length / 2)] ?? 0,
        max: Math.max(0, ...gaps),
        gapsOver50ms: gaps.filter((gap) => gap > 50),
      },
    };
    const dialog = $('//div[@data-islune-dialog][.//h2[normalize-space(.)="新建任务"]]');
    await dialog.waitForDisplayed();
    await browser.waitUntil(
      async () => (await dialog.getAttribute('data-dialog-phase')) === 'open',
    );
    await browser.keys('Escape');
    await dialog.waitForDisplayed({ reverse: true });
    // Reopen for the independent static optical sample after the timing run.
    await $('[role="toolbar"][aria-label="日程与任务操作"] button[aria-label="新建任务"]').click();
    await dialog.waitForDisplayed();
    await browser.waitUntil(
      async () => (await dialog.getAttribute('data-dialog-phase')) === 'open',
    );
    const selector = '[data-islune-dialog][data-state="open"] > .dialog-lens';
    await browser.waitUntil(
      async () => (await $(selector).getAttribute('data-glass-renderer')) === 'tiled',
    );
    const material = await opticalMaterial(selector);
    assert.equal(material.failure, undefined);
    assert.ok(material.filterIds.length > 0);
    assert.equal(material.scales.length, material.filterIds.length * 3);
    assert.equal(material.images, material.filterIds.length);
    assert.equal(
      material.loaded,
      true,
      'Every actual tile texture must load under the desktop CSP',
    );
    assert.ok(material.foregroundFilters.every((filter) => filter === 'none'));
    let optical;
    try {
      await browser.execute(() => {
        const backdrop = document.createElement('div');
        backdrop.dataset.nativeDialogBackdrop = '';
        Object.assign(backdrop.style, {
          position: 'fixed',
          inset: '0',
          zIndex: '89',
          pointerEvents: 'none',
          backgroundImage:
            'repeating-conic-gradient(#062b42 0 25%, #f6f8ff 0 50%, #00c9d8 0 75%, #e74569 0 100%)',
          // Use broad transitions that survive the dialog's 12px diffusion.
          backgroundSize: '72px 72px',
        });
        document.body.append(backdrop);
      });
      await paintFrames();
      const refracted = await browser.takeScreenshot();
      await setRefraction(
        material.filterIds,
        material.scales.map(() => 0),
      );
      const neutral = await browser.takeScreenshot();
      const backdropBlur = await browser.execute((selector) => {
        const lens = document.querySelector(selector);
        const blur = getComputedStyle(lens, '::before').backdropFilter;
        lens.style.setProperty('--dialog-backdrop-blur', '0px');
        return blur;
      }, selector);
      const sharpBackdrop = await browser.takeScreenshot();
      await browser.execute(
        (selector) =>
          document.querySelector(selector).style.removeProperty('--dialog-backdrop-blur'),
        selector,
      );
      const softening = await compareDockPixels(neutral, sharpBackdrop, material);
      assert.equal(backdropBlur, 'blur(12px)');
      assert.ok(softening.centerMean > 2, 'The real desktop glass must soften its backdrop');
      optical = await compareDockPixels(refracted, neutral, material);
      await saveEvidence('dialog-tiles-refracted-real.png', refracted);
      await saveEvidence('dialog-tiles-neutral-real.png', neutral);
      await saveEvidence('dialog-backdrop-sharp-real.png', sharpBackdrop);
      await writeFile(
        join(root, 'test-results/native/dialog-tiles-refraction-real.json'),
        JSON.stringify(
          {
            ids: material.filterIds,
            scales: material.scales,
            loaded: material.loaded,
            bounds: material.bounds,
            timing,
            optical,
            softening,
          },
          null,
          2,
        ),
      );
      assert.ok(optical.rimPixels > 100 && optical.centerPixels > 100);
      assert.ok(optical.rimMean > 0.7, 'Actual dialog edge pixels must bend under the native CSP');
      assert.ok(optical.rimChangedFraction > 0.05);
      assert.ok(optical.rimMean > optical.centerMean * 1.3 + 0.2);
      assert.equal(
        await browser.execute(
          () =>
            getComputedStyle(document.querySelector('[data-islune-dialog] .dialog-interior'))
              .filter,
        ),
        'none',
      );
    } finally {
      await setRefraction(material.filterIds, material.scales);
      await browser.execute(() =>
        document.querySelector('[data-native-dialog-backdrop]')?.remove(),
      );
      await browser.keys('Escape');
      await dialog.waitForDisplayed({ reverse: true });
    }
  });

  it('responds to real pointer press and activates before the release spring finishes', async () => {
    await navigate('/whiteboard');
    const home = await $(homeSelector);
    await home.waitForDisplayed();
    const geometry = await browser.execute((selector) => {
      const element = document.querySelector(selector);
      const { x, y, width, height } = element.getBoundingClientRect();
      const events = [];
      const listener = (event) => {
        const transform = getComputedStyle(element).transform;
        events.push({
          type: event.type,
          time: performance.now(),
          trusted: event.isTrusted,
          scale: transform === 'none' ? 1 : new DOMMatrixReadOnly(transform).a,
        });
      };
      element.addEventListener('pointerup', listener, true);
      element.addEventListener('click', listener, true);
      window.__nativeGlassPressProbe = {
        events,
        dispose: () => {
          element.removeEventListener('pointerup', listener, true);
          element.removeEventListener('click', listener, true);
        },
      };
      return {
        x: Math.round(x + width / 2),
        y: Math.round(y + height / 2),
        attached: element.hasAttribute('data-glass-motion'),
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
        idleMaterial: {
          background: getComputedStyle(element).background,
          border: getComputedStyle(element).borderColor,
          shadow: getComputedStyle(element).boxShadow,
        },
      };
    }, homeSelector);
    assert.equal(geometry.attached, true);
    assert.equal(
      geometry.reduced,
      false,
      'This real-motion case requires ordinary OS motion settings',
    );
    try {
      await browser.performActions([
        {
          type: 'pointer',
          id: 'glass-press-mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            {
              type: 'pointerMove',
              duration: 100,
              origin: 'viewport',
              x: geometry.x,
              y: geometry.y,
            },
          ],
        },
      ]);
      const hovered = await browser.execute((selector) => {
        const element = document.querySelector(selector);
        const style = getComputedStyle(element);
        return {
          material: {
            background: style.background,
            border: style.borderColor,
            shadow: style.boxShadow,
          },
          halo: Number(
            getComputedStyle(element.querySelector(':scope > [data-glass-sheen]')).opacity,
          ),
        };
      }, homeSelector);
      assert.deepEqual(
        hovered.material,
        geometry.idleMaterial,
        'Hover must preserve the resting button material',
      );
      assert.equal(hovered.halo, 0, 'Hover must not illuminate the pressure halo');
      await browser.performActions([
        {
          type: 'pointer',
          id: 'glass-press-mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            {
              type: 'pointerMove',
              duration: 100,
              origin: 'viewport',
              x: geometry.x,
              y: geometry.y,
            },
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 250 },
          ],
        },
      ]);
      let pressedScale;
      await browser.waitUntil(
        async () => {
          pressedScale = await browser.execute((selector) => {
            const transform = getComputedStyle(document.querySelector(selector)).transform;
            return transform === 'none' ? 1 : new DOMMatrixReadOnly(transform).a;
          }, homeSelector);
          return pressedScale > 1.07 && pressedScale < 1.13;
        },
        {
          timeout: 3000,
          interval: 50,
          timeoutMsg: 'The live button did not approach its physical inflated press scale',
        },
      );
      const heldHalo = await browser.execute(
        (selector) =>
          Number(
            getComputedStyle(
              document.querySelector(selector).querySelector(':scope > [data-glass-sheen]'),
            ).opacity,
          ),
        homeSelector,
      );
      assert.ok(heldHalo > 0.7, 'A real held press must illuminate the halo');
      const heldBackground = await browser.execute(
        (selector) => getComputedStyle(document.querySelector(selector)).background,
        homeSelector,
      );
      assert.equal(
        heldBackground,
        geometry.idleMaterial.background,
        'The clear glass surface must stay the same before and during press',
      );
      await browser.performActions([
        {
          type: 'pointer',
          id: 'glass-press-mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            {
              type: 'pointerMove',
              duration: 120,
              origin: 'viewport',
              x: geometry.x + 12,
              y: geometry.y - 5,
            },
          ],
        },
      ]);
      await browser.waitUntil(
        async () =>
          browser.execute((selector) => {
            const matrix = new DOMMatrixReadOnly(
              getComputedStyle(document.querySelector(selector)).transform,
            );
            return (
              Math.abs(matrix.a - matrix.d) > 0.002 &&
              Math.hypot(matrix.e, matrix.f) > 0.3 &&
              Math.hypot(matrix.e, matrix.f) < 4.4
            );
          }, homeSelector),
        {
          timeout: 3000,
          timeoutMsg: 'A held button pull must show directional strain and damped travel',
        },
      );
      await saveEvidence('liquid-glass-press-real.png', await browser.takeScreenshot());
      await browser.performActions([
        {
          type: 'pointer',
          id: 'glass-press-mouse',
          parameters: { pointerType: 'mouse' },
          actions: [{ type: 'pointerUp', button: 0 }],
        },
      ]);
      const events = await browser.execute(() => window.__nativeGlassPressProbe.events);
      const released = events.find((event) => event.type === 'pointerup');
      const activated = events.find((event) => event.type === 'click');
      assert.ok(
        released?.trusted && activated?.trusted,
        'The test must exercise native input events',
      );
      assert.ok(
        activated.time - released.time < 100,
        'Activation must not wait for a spring duration',
      );
      assert.ok(
        activated.scale > 1.02,
        'Click must fire while the release spring is still inflated',
      );
      console.log(
        `Native liquid glass press: scale=${pressedScale.toFixed(5)}, click-after-up=${(activated.time - released.time).toFixed(2)}ms`,
      );
      await browser.waitUntil(
        async () =>
          browser.execute(
            (selector) =>
              Number(
                getComputedStyle(
                  document.querySelector(selector).querySelector(':scope > [data-glass-sheen]'),
                ).opacity,
              ) === 0,
            homeSelector,
          ),
        {
          timeout: 5000,
          timeoutMsg:
            'The halo must extinguish after release even while the pointer stays over the button',
        },
      );
      await browser.performActions([
        {
          type: 'pointer',
          id: 'glass-press-mouse',
          parameters: { pointerType: 'mouse' },
          actions: [{ type: 'pointerMove', duration: 100, origin: 'viewport', x: 140, y: 100 }],
        },
      ]);
      await browser.waitUntil(
        async () =>
          browser.execute(
            (selector) => document.querySelector(selector).style.transform === '',
            homeSelector,
          ),
        { timeout: 5000, timeoutMsg: 'The release spring did not reset its presentation' },
      );
    } finally {
      await browser.releaseActions();
      await browser.execute(() => {
        window.__nativeGlassPressProbe?.dispose();
        delete window.__nativeGlassPressProbe;
      });
    }
  });
});
