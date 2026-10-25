import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeOnboarding, invoke, navigate } from './helpers.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const action = (name) => $(`[role="toolbar"][aria-label="主页操作"] button[aria-label="${name}"]`);
const fan = () => $('[role="toolbar"][aria-label="主页操作"]');
const appearance = () =>
  $('//nav[contains(@class,"settings-nav")]//button[normalize-space(.)="外观"]');
const slider = () =>
  $('[role="slider"][aria-label="背景柔和度"], input[type="range"][aria-label="背景柔和度"]');

async function phase(value) {
  await browser.waitUntil(async () => (await fan().getAttribute('data-action-phase')) === value);
}

async function circleStrain(element) {
  return browser.execute(
    (element) => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(element.parentElement).transform);
      return Math.abs(Math.hypot(matrix.a, matrix.b) - Math.hypot(matrix.c, matrix.d));
    },
    await element,
  );
}

async function center(element) {
  return browser.execute(
    (element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x: Math.round(x + width / 2), y: Math.round(y + height / 2), width, height };
    },
    await element,
  );
}

async function drag(from, to, id) {
  await browser.performActions([
    {
      type: 'pointer',
      id,
      parameters: { pointerType: 'mouse' },
      actions: [
        { type: 'pointerMove', duration: 100, origin: 'viewport', x: from.x, y: from.y },
        { type: 'pointerDown', button: 0 },
        ...[0.25, 0.5, 0.75, 1].map((fraction) => ({
          type: 'pointerMove',
          duration: 80,
          origin: 'viewport',
          x: Math.round(from.x + (to.x - from.x) * fraction),
          y: Math.round(from.y + (to.y - from.y) * fraction),
        })),
      ],
    },
  ]);
}

async function release(id) {
  await browser.performActions([
    {
      type: 'pointer',
      id,
      parameters: { pointerType: 'mouse' },
      actions: [{ type: 'pointerUp', button: 0 }],
    },
  ]);
  await browser.releaseActions();
}

async function controlPresentation(selector) {
  return browser.execute((selector) => {
    const input = document.querySelector(selector);
    const host = input.parentElement;
    const thumb = host.querySelector('[class$="__thumb"]');
    const style = getComputedStyle(thumb);
    const { x, y, width, height } = thumb.getBoundingClientRect();
    const filterId = thumb.getAttribute('data-glass-filter-id');
    return {
      active: thumb.getAttribute('data-control-active'),
      renderer: thumb.getAttribute('data-glass-renderer'),
      pressed: host.getAttribute('data-pressed'),
      pressure: Number.parseFloat(getComputedStyle(host).getPropertyValue('--control-press')),
      background: style.backgroundColor,
      backgroundImage: style.backgroundImage,
      filter: style.backdropFilter,
      filterId,
      scales: [
        ...(document
          .getElementById(filterId)
          ?.querySelectorAll('feDisplacementMap[data-refraction]') ?? []),
      ].map((element) => Number(element.getAttribute('scale'))),
      bounds: { x, y, width, height },
      viewportWidth: innerWidth,
    };
  }, selector);
}

async function compareHeldPixels(first, second, geometry) {
  return browser.execute(
    async ({ first, second, bounds, viewportWidth }) => {
      async function crop(base64) {
        const bitmap = await createImageBitmap(
          new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/png' }),
        );
        const scale = bitmap.width / viewportWidth;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(bounds.width * scale);
        canvas.height = Math.round(bounds.height * scale);
        const context = canvas.getContext('2d');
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
        return context.getImageData(0, 0, canvas.width, canvas.height);
      }
      const a = await crop(first),
        b = await crop(second);
      let sum = 0,
        changed = 0,
        pixels = 0;
      for (let y = 2; y < a.height - 2; y++)
        for (let x = 2; x < a.width - 2; x++) {
          const index = (y * a.width + x) * 4;
          let difference = 0;
          for (let channel = 0; channel < 3; channel++)
            difference += Math.abs(a.data[index + channel] - b.data[index + channel]);
          difference /= 3;
          sum += difference;
          pixels++;
          if (difference > 2) changed++;
        }
      return { mean: sum / pixels, changedFraction: changed / pixels, pixels };
    },
    { first, second, ...geometry },
  );
}

function assertOpaqueWhite(color) {
  // WebView2 can retain the rgba spelling for an animated calc whose alpha has
  // settled to 1. Both serializations denote exactly the same opaque white.
  assert.match(color, /^(?:rgb\(255, 255, 255\)|rgba\(255, 255, 255, 1\))$/);
}

async function whiteCoreFraction(screenshot, geometry) {
  return browser.execute(
    async ({ screenshot, bounds, viewportWidth }) => {
      const bitmap = await createImageBitmap(
        new Blob([Uint8Array.from(atob(screenshot), (character) => character.charCodeAt(0))], {
          type: 'image/png',
        }),
      );
      const scale = bitmap.width / viewportWidth;
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bounds.width * scale);
      canvas.height = Math.round(bounds.height * scale);
      const context = canvas.getContext('2d');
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
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let white = 0,
        pixels = 0;
      for (let y = Math.ceil(canvas.height * 0.3); y < canvas.height * 0.7; y++) {
        for (let x = Math.ceil(canvas.width * 0.3); x < canvas.width * 0.7; x++) {
          const index = (y * canvas.width + x) * 4;
          if (data[index] >= 250 && data[index + 1] >= 250 && data[index + 2] >= 250) white++;
          pixels++;
        }
      }
      return white / pixels;
    },
    { screenshot, ...geometry },
  );
}

describe('real circular page actions and glass setting controls', () => {
  before(completeOnboarding);

  it('separates home actions, resists a held drag, preserves edits on close and keeps successful saves', async () => {
    const directory = join(root, 'test-results/native');
    await mkdir(directory, { recursive: true });
    await navigate('/');
    await action('编辑主页').waitForClickable();
    assert.equal(await action('添加组件').isDisplayed(), false);
    await browser.execute(() => {
      const toolbar = document.querySelector('[role="toolbar"][aria-label="主页操作"]');
      toolbar.addEventListener(
        'click',
        () => {
          window.__nativeFanFrames = new Promise((resolve) => {
            const frames = [],
              started = performance.now();
            const sample = () => {
              const canvas = toolbar.querySelector('[data-liquid-bridge]');
              const context = canvas.getContext('2d');
              let painted = 0;
              if (canvas.width && canvas.height) {
                const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
                for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 12) painted++;
              }
              const tool = toolbar.querySelector('.floating-action-tools button');
              const anchor = toolbar.querySelector('.floating-action-anchor button');
              frames.push({
                phase: toolbar.getAttribute('data-action-phase'),
                painted,
                separation: anchor.getBoundingClientRect().y - tool.getBoundingClientRect().y,
              });
              if (performance.now() - started < 700) requestAnimationFrame(sample);
              else resolve(frames);
            };
            requestAnimationFrame(sample);
          });
        },
        { once: true, capture: true },
      );
    });
    await action('编辑主页').click();
    await phase('open');
    const split = await browser.execute(() => window.__nativeFanFrames);
    const opening = split.filter((sample) => sample.phase === 'opening');
    assert.ok(opening.length > 2, 'The real fan must pass through multiple opening frames');
    assert.ok(
      split.some((sample) => sample.painted > 100),
      'The split neck must actually paint',
    );
    assert.ok(
      Math.max(...opening.map((frame) => frame.separation)) -
        Math.min(...opening.map((frame) => frame.separation)) >
        20,
    );
    const circle = action('添加组件');
    const origin = await center(circle);
    assert.ok(origin.width >= 44 && Math.abs(origin.width - origin.height) <= 1);
    assert.equal((await circle.getText()).trim(), '');
    assert.equal(await circle.getAttribute('data-glass-renderer'), 'refractive');
    try {
      await drag(origin, { x: origin.x - 45, y: origin.y - 18 }, 'native-round-action-drag');
      assert.equal(await circle.getAttribute('data-dragging'), 'true');
      const moved = await center(circle);
      assert.ok(Math.hypot(moved.x - origin.x, moved.y - origin.y) > 1);
      assert.ok(Math.hypot(moved.x - origin.x, moved.y - origin.y) < 6.3);
      assert.ok(
        (await circleStrain(circle)) > 0.02,
        'Dragging must deform the lens, not only translate it',
      );
      await browser.saveScreenshot(join(directory, 'circular-actions-held-real.png'));
      assert.equal(await $('[role="dialog"]').isExisting(), false);
      await release('native-round-action-drag');
      await browser.waitUntil(async () => {
        const returned = await center(circle);
        return (
          Math.hypot(returned.x - origin.x, returned.y - origin.y) < 2 &&
          (await circleStrain(circle)) < 0.001
        );
      });
      assert.equal(
        await $('[role="dialog"]').isExisting(),
        false,
        'A held drag must not create a click',
      );
      const closeButton = action('收起主页操作');
      const closeOrigin = await center(closeButton);
      const closeMaterial = () =>
        browser.execute(() => {
          const style = getComputedStyle(
            document.querySelector('button[aria-label="收起主页操作"]'),
          );
          return { color: style.backgroundColor, image: style.backgroundImage };
        });
      const red = await closeMaterial();
      await drag(
        closeOrigin,
        { x: closeOrigin.x + 18, y: closeOrigin.y - 10 },
        'native-close-red-drag',
      );
      assert.deepEqual(
        await closeMaterial(),
        red,
        'The red close material must survive a held drag',
      );
      const closeMoved = await center(closeButton);
      assert.ok(Math.hypot(closeMoved.x - closeOrigin.x, closeMoved.y - closeOrigin.y) < 6.3);
      await browser.saveScreenshot(join(directory, 'circular-close-red-held-real.png'));
      await release('native-close-red-drag');
      assert.equal(await closeButton.getAttribute('aria-expanded'), 'true');
      assert.deepEqual(await closeMaterial(), red);
      const before = await $$('.widget').length;
      await (await $$('[aria-label="复制组件"]'))[0].click();
      await browser.waitUntil(async () => (await $$('.widget')).length === before + 1);
      await action('收起主页操作').click();
      await phase('closed');
      assert.equal((await $$('.widget')).length, before + 1, 'Closing retains the unsaved layout');
      assert.equal(
        (await $('.dashboard-grid').getAttribute('class')).split(/\s+/).includes('editing'),
        false,
      );
      assert.equal((await $$('.widget-drag')).length, 0);
      assert.equal((await $$('[aria-label="复制组件"]')).length, 0);
      for (const handle of await $$('.react-resizable-handle'))
        assert.equal(await handle.isDisplayed(), false);
      await browser.saveScreenshot(join(directory, 'circular-actions-closed-real.png'));
      const heading = (await $$('.widget-heading'))[0];
      const stopped = await center(heading);
      await drag(stopped, { x: stopped.x + 90, y: stopped.y + 70 }, 'closed-widget-drag');
      await release('closed-widget-drag');
      const still = await center(heading);
      assert.ok(Math.hypot(still.x - stopped.x, still.y - stopped.y) < 1);
      await action('编辑主页').click();
      await phase('open');
      assert.equal((await $$('.widget')).length, before + 1);
      await action('撤销').click();
      await browser.waitUntil(async () => (await $$('.widget')).length === before);
      await action('保存布局').click();
      await action('编辑主页').waitForDisplayed();
      const saved = await invoke('dashboard_load');
      await browser.reloadSession();
      await completeOnboarding();
      await navigate('/');
      assert.deepEqual(await invoke('dashboard_load'), saved);
      await mkdir(join(root, 'test-results/native'), { recursive: true });
      await browser.saveScreenshot(join(root, 'test-results/native/circular-actions-real.png'));
    } finally {
      await browser.releaseActions();
    }
  });

  it('catches the first drag during entrance and retains capture through the open transition', async () => {
    await navigate('/');
    const trigger = action('编辑主页');
    await trigger.waitForClickable();
    assert.match(
      await browser.execute(
        () =>
          getComputedStyle(document.querySelector('button[aria-label="编辑主页"]')).borderTopColor,
      ),
      /^rgba\(0,\s*0,\s*0,\s*0\)$/,
    );
    const origin = await center(trigger);
    await browser.execute(() => {
      const button = document.querySelector('button[aria-label="添加组件"]');
      const toolbar = button.closest('[data-action-island]');
      button.addEventListener(
        'pointerdown',
        (event) => {
          window.__firstNativeDrag = {
            phase: toolbar.getAttribute('data-action-phase'),
            id: event.pointerId,
            trusted: event.isTrusted,
          };
        },
        { once: true },
      );
    });
    const id = 'first-opening-drag';
    try {
      // One native input sequence starts the entrance, then grabs a visible
      // circle before the spring settles. No synthetic DOM pointer events.
      await browser.performActions([
        {
          type: 'pointer',
          id,
          parameters: { pointerType: 'mouse' },
          actions: [
            { type: 'pointerMove', duration: 0, origin: 'viewport', x: origin.x, y: origin.y },
            { type: 'pointerDown', button: 0 },
            { type: 'pointerUp', button: 0 },
            { type: 'pause', duration: 280 },
            {
              type: 'pointerMove',
              duration: 0,
              origin: 'viewport',
              x: origin.x,
              y: origin.y - 140,
            },
            { type: 'pointerDown', button: 0 },
            {
              type: 'pointerMove',
              duration: 80,
              origin: 'viewport',
              x: origin.x - 20,
              y: origin.y - 148,
            },
            { type: 'pause', duration: 500 },
            {
              type: 'pointerMove',
              duration: 80,
              origin: 'viewport',
              x: origin.x - 30,
              y: origin.y - 152,
            },
          ],
        },
      ]);
      await phase('open');
      const evidence = await browser.execute(() => {
        const button = document.querySelector('button[aria-label="添加组件"]');
        const matrix = new DOMMatrixReadOnly(getComputedStyle(button.parentElement).transform);
        return {
          ...window.__firstNativeDrag,
          phaseNow: button.closest('[data-action-island]').getAttribute('data-action-phase'),
          dragging: button.getAttribute('data-dragging'),
          captured: button.hasPointerCapture(window.__firstNativeDrag?.id),
          travel: Math.hypot(matrix.e, matrix.f),
        };
      });
      await mkdir(join(root, 'test-results/native'), { recursive: true });
      await writeFile(
        join(root, 'test-results/native/first-opening-drag.json'),
        JSON.stringify(evidence, null, 2),
      );
      assert.equal(evidence.trusted, true);
      assert.equal(evidence.phase, 'opening');
      assert.equal(evidence.phaseNow, 'open');
      assert.equal(evidence.dragging, 'true');
      assert.equal(evidence.captured, true);
      assert.ok(evidence.travel > 1 && evidence.travel < 6.3);
    } finally {
      await release(id);
    }
    assert.equal(await $('[role="dialog"]').isExisting(), false);
    await action('收起主页操作').click();
    await phase('closed');
    await browser.saveScreenshot(
      join(root, 'test-results/native/circular-borderless-rest-real.png'),
    );
  });

  it('uses keyboard and real pointer input for the glass range and stores its final value across restart', async () => {
    const previous = await invoke('setting_get', { key: 'ui.preferences' });
    try {
      await navigate('/settings');
      await appearance().click();
      await slider().waitForEnabled();
      assert.equal(await slider().getAttribute('min'), '0');
      assert.equal(await slider().getAttribute('max'), '20');
      await slider().click();
      await browser.keys('Home');
      await browser.waitUntil(async () => (await slider().getValue()) === '0');
      await browser.keys('ArrowRight');
      await browser.waitUntil(async () => (await slider().getValue()) === '1');
      await browser.keys('End');
      await browser.waitUntil(async () => (await slider().getValue()) === '20');
      await browser.waitUntil(
        async () => (await invoke('setting_get', { key: 'ui.preferences' }))?.glassBlur === 20,
      );
      const geometry = await center(slider());
      const left = geometry.x - geometry.width / 2 + 20;
      const right = geometry.x + geometry.width / 2 - 20;
      await drag(
        { x: Math.round(right), y: geometry.y },
        { x: Math.round(left), y: geometry.y },
        'native-glass-slider',
      );
      await release('native-glass-slider');
      await browser.waitUntil(async () => (await slider().getValue()) === '0');
      await browser.waitUntil(
        async () => (await invoke('setting_get', { key: 'ui.preferences' }))?.glassBlur === 0,
      );
      await browser.reloadSession();
      await completeOnboarding();
      await navigate('/settings');
      await appearance().click();
      await slider().waitForEnabled();
      assert.equal(await slider().getValue(), '0');
      assert.equal(await slider().getAttribute('aria-valuetext'), '0 像素');
    } finally {
      await browser.releaseActions();
      await invoke('setting_set', { key: 'ui.preferences', value: previous ?? {} });
      await browser.refresh();
      await completeOnboarding();
    }
  });

  it('toggles native glass switches exactly once for keyboard, click and a held drag', async () => {
    const previous = await invoke('setting_get', { key: 'ui.preferences' });
    try {
      await invoke('setting_set', {
        key: 'ui.preferences',
        value: { ...(previous ?? {}), highContrast: false },
      });
      await browser.refresh();
      await completeOnboarding();
      await navigate('/settings');
      await appearance().click();
      const selected = () =>
        $('//input[@role="switch"][@aria-labelledby=//strong[normalize-space(.)="高对比度"]/@id]');
      await selected().waitForExist();
      await selected().scrollIntoView();
      await selected().click();
      await browser.waitUntil(
        async () => (await invoke('setting_get', { key: 'ui.preferences' }))?.highContrast === true,
      );
      // Focus remains on the real transparent checkbox after pointer activation.
      await browser.keys('Space');
      await browser.waitUntil(
        async () =>
          (await invoke('setting_get', { key: 'ui.preferences' }))?.highContrast === false,
      );
      const geometry = await center(selected());
      await drag(
        { x: Math.round(geometry.x - geometry.width / 2 + 12), y: geometry.y },
        { x: Math.round(geometry.x + geometry.width / 2 - 8), y: geometry.y },
        'native-glass-switch',
      );
      await release('native-glass-switch');
      await browser.waitUntil(
        async () => (await invoke('setting_get', { key: 'ui.preferences' }))?.highContrast === true,
      );
      assert.equal(await selected().isSelected(), true);
      await browser.reloadSession();
      await completeOnboarding();
      await navigate('/settings');
      await appearance().click();
      await selected().waitForExist();
      assert.equal(await selected().isSelected(), true);
    } finally {
      await browser.releaseActions();
      await invoke('setting_set', { key: 'ui.preferences', value: previous ?? {} });
      await browser.refresh();
      await completeOnboarding();
    }
  });

  it('renders white resting controls and actual refractive held frames in the desktop WebView', async () => {
    const previous = await invoke('setting_get', { key: 'ui.preferences' });
    const previousGeneral = await invoke('setting_get', { key: 'general.preferences' });
    const directory = join(root, 'test-results/native');
    await mkdir(directory, { recursive: true });
    try {
      await invoke('setting_set', {
        key: 'ui.preferences',
        value: {
          ...(previous ?? {}),
          theme: 'light',
          glassBlur: 10,
          reduceMotion: false,
          reduceTransparency: false,
          highContrast: false,
        },
      });
      await browser.refresh();
      await completeOnboarding();
      await navigate('/settings');
      await appearance().click();
      const evidence = {};
      for (const [kind, target] of [
        ['slider', '.glass-slider__input[aria-label="背景柔和度"]'],
        ['switch', '.settings-panel .glass-switch__input'],
      ]) {
        let selector = target;
        if (kind === 'switch') {
          await navigate('/settings');
          await $(
            '//nav[contains(@class,"settings-nav")]//button[normalize-space(.)="通用"]',
          ).click();
          selector = await browser.execute(() => {
            const label = [...document.querySelectorAll('.setting-row strong')].find(
              (element) => element.textContent === '关闭主窗口后留在托盘',
            );
            if (!label) throw new Error('The actual general setting label must exist');
            return `.settings-panel .glass-switch__input[aria-labelledby="${CSS.escape(label.id)}"]`;
          });
        }
        const input = $(selector);
        await input.waitForEnabled();
        // The control already fits the viewport. EdgeDriver's default start
        // alignment scrolls the document and offsets the native screenshot crop.
        await input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const idle = await controlPresentation(selector);
        assert.equal(idle.active, 'false');
        assert.equal(idle.filter, 'none');
        assertOpaqueWhite(idle.background);
        assert.equal(idle.backgroundImage, 'none');
        const idleWhite = await whiteCoreFraction(await browser.takeScreenshot(), idle);
        assert.ok(idleWhite > 0.98, 'The actual resting lens core must be opaque white');
        await browser.saveScreenshot(join(directory, `control-${kind}-idle-real.png`));
        const x = Math.round(idle.bounds.x + idle.bounds.width / 2);
        const y = Math.round(idle.bounds.y + idle.bounds.height / 2);
        const id = `native-held-${kind}`;
        await browser.performActions([
          {
            type: 'pointer',
            id,
            parameters: { pointerType: 'mouse' },
            actions: [
              { type: 'pointerMove', duration: 100, origin: 'viewport', x, y },
              { type: 'pointerDown', button: 0 },
            ],
          },
        ]);
        await browser.waitUntil(async () => {
          const state = await controlPresentation(selector);
          return (
            state.active === 'true' &&
            Math.abs(state.pressure - 1) < 0.001 &&
            Math.abs(state.bounds.width - idle.bounds.width * 1.5) < 0.03 &&
            Math.abs(state.bounds.height - idle.bounds.height * 1.5) < 0.03
          );
        });
        const held = await controlPresentation(selector);
        assert.equal(held.renderer, 'refractive');
        assert.match(held.filter, /url\(/);
        assert.equal(held.scales.length, 7);
        assert.ok(held.scales.every((value) => value > 0));
        assert.ok(held.bounds.width > idle.bounds.width * 1.2);
        assert.ok(held.bounds.height > idle.bounds.height * 1.1);
        await browser.saveScreenshot(join(directory, `control-${kind}-held-clean-real.png`));
        // Keep the product capture above clean. The patterned backdrop below is
        // only an optical A/B probe and is removed before the release capture.
        await browser.execute((selector) => {
          document.querySelector(selector).parentElement.style.backgroundImage =
            'repeating-linear-gradient(90deg,#06314d 0 4px,#fff 4px 8px,#e94b74 8px 12px,#00a6d5 12px 16px)';
        }, selector);
        await browser.execute(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        const refracted = await browser.takeScreenshot();
        await writeFile(
          join(directory, `control-${kind}-held-real.png`),
          Buffer.from(refracted, 'base64'),
        );
        await browser.execute((filterId) => {
          document
            .getElementById(filterId)
            .querySelectorAll('feDisplacementMap[data-refraction]')
            .forEach((element) => element.setAttribute('scale', '0'));
        }, held.filterId);
        await browser.execute(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        const neutral = await browser.takeScreenshot();
        const neutralGeometry = await controlPresentation(selector);
        assert.ok(Math.abs(neutralGeometry.bounds.width - held.bounds.width) < 0.1);
        assert.ok(Math.abs(neutralGeometry.bounds.height - held.bounds.height) < 0.1);
        const optical = await compareHeldPixels(refracted, neutral, held);
        assert.ok(optical.pixels > 300);
        assert.ok(optical.mean > 0.7, `${kind} held refraction mean=${optical.mean}`);
        assert.ok(optical.changedFraction > 0.05);
        await browser.execute(({ filterId, scales }) => {
          document
            .getElementById(filterId)
            .querySelectorAll('feDisplacementMap[data-refraction]')
            .forEach((element, index) => element.setAttribute('scale', String(scales[index])));
        }, held);
        await browser.performActions([
          {
            type: 'pointer',
            id,
            parameters: { pointerType: 'mouse' },
            actions: [
              { type: 'pointerMove', duration: 120, origin: 'viewport', x: x - 12, y: y + 2 },
            ],
          },
        ]);
        const moved = await controlPresentation(selector);
        assert.ok(Math.abs(moved.bounds.x - held.bounds.x) > 1);
        await browser.saveScreenshot(join(directory, `control-${kind}-dragging-real.png`));
        await release(id);
        await browser.execute((selector) => {
          document.querySelector(selector).parentElement.style.backgroundImage = '';
        }, selector);
        await browser.waitUntil(async () => {
          const state = await controlPresentation(selector);
          return state.active === 'false' && Math.abs(state.pressure) < 0.001;
        });
        const released = await controlPresentation(selector);
        assert.equal(released.filter, 'none');
        assertOpaqueWhite(released.background);
        await browser.waitUntil(
          async () =>
            Math.abs((await controlPresentation(selector)).bounds.width - idle.bounds.width) < 0.1,
        );
        const releasedWhite = await whiteCoreFraction(
          await browser.takeScreenshot(),
          await controlPresentation(selector),
        );
        assert.ok(releasedWhite > 0.98, 'The released lens core must return to opaque white');
        await browser.saveScreenshot(join(directory, `control-${kind}-released-real.png`));
        // Native down/up in one action sequence can complete before the first
        // animation frame. It must still produce a visible finite lens response.
        await browser.execute((selector) => {
          const field = document.querySelector(selector);
          const host = field.parentElement;
          const events = [];
          window.__nativeQuickControlEvents = events;
          const controller = new AbortController();
          const record = (event) =>
            events.push({
              type: event.type,
              time: performance.now(),
              trusted: event.isTrusted,
              checked: field.checked,
              pressed: host.getAttribute('data-pressed'),
              pressure: Number.parseFloat(
                getComputedStyle(host).getPropertyValue('--control-press'),
              ),
            });
          for (const type of [
            'pointerdown',
            'pointerup',
            'click',
            'change',
            'lostpointercapture',
            'blur',
          ])
            field.addEventListener(type, record, { capture: true, signal: controller.signal });
          window.__nativeQuickControlFrames = new Promise((resolve) => {
            field.addEventListener(
              'pointerdown',
              (event) => {
                const frames = [],
                  start = performance.now();
                const sample = () => {
                  frames.push({
                    time: performance.now() - start,
                    trustedPointerDown: event.isTrusted,
                    pressed: host.getAttribute('data-pressed'),
                    checked: field.checked,
                    pressure: Number.parseFloat(
                      getComputedStyle(host).getPropertyValue('--control-press'),
                    ),
                    active:
                      host
                        .querySelector('[data-control-active]')
                        ?.getAttribute('data-control-active') === 'true',
                  });
                  if (performance.now() - start < 650) requestAnimationFrame(sample);
                  else {
                    controller.abort();
                    resolve(frames);
                  }
                };
                requestAnimationFrame(sample);
              },
              { once: true, capture: true },
            );
          });
        }, selector);
        const quick = await controlPresentation(selector);
        await browser.performActions([
          {
            type: 'pointer',
            id: `quick-${kind}`,
            parameters: { pointerType: 'mouse' },
            actions: [
              {
                type: 'pointerMove',
                duration: 0,
                origin: 'viewport',
                x: Math.round(quick.bounds.x + quick.bounds.width / 2),
                y: Math.round(quick.bounds.y + quick.bounds.height / 2),
              },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ]);
        await browser.releaseActions();
        const quickFrames = await browser.execute(() => window.__nativeQuickControlFrames);
        await writeFile(
          join(directory, `control-${kind}-quick-real.json`),
          JSON.stringify(quickFrames, null, 2),
        );
        const quickEvents = await browser.execute(() => window.__nativeQuickControlEvents);
        await writeFile(
          join(directory, `control-${kind}-quick-events-real.json`),
          JSON.stringify(quickEvents, null, 2),
        );
        assert.ok(
          quickFrames.every((frame) => frame.trustedPointerDown),
          'Quick feedback must follow actual native pointer input',
        );
        assert.ok(
          Math.max(...quickFrames.map((frame) => frame.pressure)) > 0.15,
          `${kind} quick pressure peak must exceed 0.15`,
        );
        assert.ok(quickFrames.filter((frame) => frame.active).length > 1);
        await browser.waitUntil(
          async () => (await controlPresentation(selector)).active === 'false',
        );
        evidence[kind] = {
          idle,
          held,
          moved,
          released,
          idleWhite,
          releasedWhite,
          optical,
          quickFrames,
        };
      }
      await writeFile(
        join(directory, 'control-press-real.json'),
        JSON.stringify(evidence, null, 2),
      );
    } finally {
      await browser.releaseActions();
      await invoke('setting_set', { key: 'ui.preferences', value: previous ?? {} });
      await invoke('setting_set', { key: 'general.preferences', value: previousGeneral ?? {} });
      await browser.refresh();
      await completeOnboarding();
    }
  });

  it('preserves visible held feedback when reduced motion is enabled through the actual settings UI', async () => {
    const previous = await invoke('setting_get', { key: 'ui.preferences' });
    try {
      await navigate('/settings');
      await appearance().click();
      const reduce = () =>
        $(
          '//input[@role="switch"][@aria-labelledby=//strong[normalize-space(.)="减少动态效果"]/@id]',
        );
      await reduce().waitForExist();
      if (!(await reduce().isSelected())) await reduce().click();
      await browser.waitUntil(
        async () => (await invoke('setting_get', { key: 'ui.preferences' }))?.reduceMotion === true,
      );
      const selector = '.glass-slider__input[aria-label="背景柔和度"]';
      await slider().waitForEnabled();
      const resting = await controlPresentation(selector);
      const id = 'native-reduced-feedback';
      await browser.performActions([
        {
          type: 'pointer',
          id,
          parameters: { pointerType: 'mouse' },
          actions: [
            {
              type: 'pointerMove',
              duration: 100,
              origin: 'viewport',
              x: Math.round(resting.bounds.x + resting.bounds.width / 2),
              y: Math.round(resting.bounds.y + resting.bounds.height / 2),
            },
            { type: 'pointerDown', button: 0 },
          ],
        },
      ]);
      const pressed = await controlPresentation(selector);
      assert.equal(pressed.pressure, 1, 'Reduced motion must still acknowledge a held pointer');
      assert.equal(pressed.renderer, 'refractive');
      assert.match(pressed.filter, /url\(/);
      assert.equal(pressed.background, 'rgba(255, 255, 255, 0)');
      assert.ok(
        Math.abs(pressed.bounds.width - resting.bounds.width) < 0.01,
        'Reduced motion must avoid swelling the lens',
      );
      await release(id);
      const released = await controlPresentation(selector);
      assert.equal(released.pressure, 0);
      assert.equal(released.background, 'rgb(255, 255, 255)');
      await reduce().click();
      await browser.waitUntil(
        async () =>
          (await invoke('setting_get', { key: 'ui.preferences' }))?.reduceMotion === false,
      );
      await navigate('/');
      await action('编辑主页').click();
      await phase('open');
      assert.ok((await $$('.widget-drag')).length > 0);
      await action('收起主页操作').click();
      await phase('closed');
      assert.equal((await $$('.widget-drag')).length, 0);
    } finally {
      await browser.releaseActions();
      await invoke('setting_set', { key: 'ui.preferences', value: previous ?? {} });
      await browser.refresh();
      await completeOnboarding();
    }
  });
});
