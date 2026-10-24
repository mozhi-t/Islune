import { expect, test, type Locator, type Page } from '@playwright/test';

const toolbar = (page: Page) => page.getByRole('toolbar', { name: '主页操作', exact: true });
const edit = (page: Page) => toolbar(page).getByRole('button', { name: '编辑主页', exact: true });
const close = (page: Page) =>
  toolbar(page).getByRole('button', { name: '收起主页操作', exact: true });

async function settleFan(page: Page, expanded: boolean) {
  await expect(toolbar(page)).toHaveAttribute('data-action-phase', expanded ? 'open' : 'closed');
}

async function expectRoundActions(page: Page) {
  const actions = toolbar(page).getByRole('button');
  const boxes = [];
  for (const action of await actions.all()) {
    const box = (await action.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(Math.abs(box.width - box.height)).toBeLessThanOrEqual(1);
    expect((await action.innerText()).trim()).toBe('');
    await expect(action).toHaveAccessibleName(/\S/);
    await expect(action).toHaveAttribute('data-glass-renderer', 'refractive');
    boxes.push(box);
  }
  boxes.sort((a, b) => a.y - b.y);
  for (let index = 1; index < boxes.length; index++) {
    const above = boxes[index - 1]!;
    const below = boxes[index]!;
    expect(Math.abs(above.x - below.x)).toBeLessThanOrEqual(1);
    expect(below.y - above.y - above.height).toBeGreaterThanOrEqual(10);
  }
  return actions;
}

async function origin(control: Locator) {
  const bounds = (await control.boundingBox())!;
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

async function dragStrain(control: Locator) {
  return control.locator('..').evaluate((element) => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
    return Math.abs(Math.hypot(matrix.a, matrix.b) - Math.hypot(matrix.c, matrix.d));
  });
}

test('home exposes one writing action and separates its editing tools into spaced circular lenses', async ({
  page,
}) => {
  await page.goto('/');
  await expect(edit(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(edit(page)).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
  await expect(toolbar(page).getByRole('button')).toHaveCount(1);
  await expect(toolbar(page).getByRole('button', { name: '添加组件', exact: true })).toHaveCount(0);
  await expect(toolbar(page)).toHaveCSS('backdrop-filter', 'none');
  await expect(toolbar(page)).toHaveCSS('box-shadow', 'none');
  await edit(page).click();
  await expect(close(page)).toHaveAttribute('aria-expanded', 'true');
  await settleFan(page, true);
  await expect(toolbar(page).getByRole('button')).toHaveCount(6);
  await expectRoundActions(page);
  for (const name of ['添加组件', '保存布局', '重置', '撤销', '重做']) {
    await expect(toolbar(page).getByRole('button', { name, exact: true })).toBeVisible();
  }
  const tint = await close(page).evaluate((element) => getComputedStyle(element).color);
  expect(tint).not.toBe(await editColor(page));
  await toolbar(page).getByRole('button', { name: '添加组件', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '添加小组件', exact: true })).toBeVisible();
});

async function editColor(page: Page) {
  // The distinct close color is semantic. Compare it with the ordinary enabled
  // action color rather than hard-coding a theme-specific red RGB value.
  return toolbar(page)
    .getByRole('button', { name: '添加组件', exact: true })
    .evaluate((element) => getComputedStyle(element).color);
}

test('the split uses a real painted liquid bridge and can reverse from its current spring position', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await expect(edit(page)).toBeVisible();
  await page.evaluate(() => {
    type Sample = { phase: string | null; painted: number; separation: number; image?: string };
    const samples: Sample[] = [];
    const probe = window as unknown as { __actionSeparation: Promise<Sample[]> };
    probe.__actionSeparation = new Promise((resolve) => {
      const started = performance.now();
      const sample = () => {
        const container = document.querySelector('[role="toolbar"][aria-label="主页操作"]');
        const bridge = container?.querySelector<HTMLCanvasElement>('canvas[data-liquid-bridge]');
        const context = bridge?.getContext('2d');
        let painted = 0;
        if (bridge && context && bridge.width && bridge.height) {
          const pixels = context.getImageData(0, 0, bridge.width, bridge.height).data;
          for (let index = 3; index < pixels.length; index += 4) {
            if (pixels[index]! > 12) painted++;
          }
        }
        samples.push({
          phase: container?.getAttribute('data-action-phase') ?? null,
          painted,
          separation: (() => {
            const action = container?.querySelector('.floating-action-tools button');
            const anchor = container?.querySelector('.floating-action-anchor button');
            return action && anchor
              ? anchor.getBoundingClientRect().y - action.getBoundingClientRect().y
              : 0;
          })(),
          ...(painted > 100 && !samples.some((entry) => entry.image)
            ? { image: bridge!.toDataURL('image/png') }
            : {}),
        });
        if (performance.now() - started < 650) requestAnimationFrame(sample);
        else resolve(samples);
      };
      requestAnimationFrame(sample);
    });
  });
  await edit(page).click();
  const samples = await page.evaluate(
    () =>
      (
        window as unknown as {
          __actionSeparation: Promise<
            { phase: string; painted: number; separation: number; image?: string }[]
          >;
        }
      ).__actionSeparation,
  );
  expect(samples.some((sample) => sample.phase === 'opening')).toBe(true);
  expect(samples.some((sample) => sample.painted > 100)).toBe(true);
  const opening = samples.filter((sample) => sample.phase === 'opening');
  expect(opening.length).toBeGreaterThan(2);
  expect(Math.max(...opening.map((sample) => sample.separation))).toBeGreaterThan(
    Math.min(...opening.map((sample) => sample.separation)) + 20,
  );
  const frame = samples.find((sample) => sample.image)?.image;
  await testInfo.attach('painted-separating-liquid-bridge', {
    body: Buffer.from(frame!.split(',')[1]!, 'base64'),
    contentType: 'image/png',
  });
  await settleFan(page, true);
  await close(page).click();
  await edit(page).click({ force: true });
  await close(page).click({ force: true });
  await edit(page).click({ force: true });
  await settleFan(page, true);
  await expectRoundActions(page);
  await expect(toolbar(page).locator('canvas[data-liquid-bridge]')).toBeHidden();
  await close(page).click();
  await settleFan(page, false);
  await expect(toolbar(page).getByRole('button')).toHaveCount(1);
});

test('dragging an expanded circle bends the lens and returns it without activating its action', async ({
  page,
}) => {
  await page.goto('/');
  await edit(page).click();
  await settleFan(page, true);
  const add = toolbar(page).getByRole('button', { name: '添加组件', exact: true });
  const before = await origin(add);
  await page.mouse.move(before.x, before.y);
  await page.mouse.down();
  await page.mouse.move(before.x - 50, before.y - 20, { steps: 6 });
  await expect(add).toHaveAttribute('data-dragging', 'true');
  await expect.poll(() => dragStrain(add)).toBeGreaterThan(0.02);
  await expect
    .poll(async () =>
      Math.hypot((await origin(add)).x - before.x, (await origin(add)).y - before.y),
    )
    .toBeGreaterThan(1);
  const displacement = Math.hypot(
    (await origin(add)).x - before.x,
    (await origin(add)).y - before.y,
  );
  expect(displacement).toBeLessThan(6.3);
  // Even a long diagonal pull keeps the button anchored within a small radius.
  await page.mouse.move(before.x - 180, before.y - 120, { steps: 6 });
  await expect
    .poll(async () =>
      Math.hypot((await origin(add)).x - before.x, (await origin(add)).y - before.y),
    )
    .toBeLessThan(6.3);
  await expect(page.getByRole('dialog', { name: '添加小组件', exact: true })).toHaveCount(0);
  await page.mouse.up();
  await page.mouse.move(140, 100);
  await expect
    .poll(async () =>
      Math.hypot((await origin(add)).x - before.x, (await origin(add)).y - before.y),
    )
    .toBeLessThan(1);
  await expect.poll(() => dragStrain(add)).toBeLessThan(0.001);
  await expect(page.getByRole('dialog', { name: '添加小组件', exact: true })).toHaveCount(0);
  await add.click();
  await expect(page.getByRole('dialog', { name: '添加小组件', exact: true })).toBeVisible();
});

test('the first press while opening starts a drag and keeps it alive when the fan settles', async ({
  page,
}) => {
  await page.goto('/');
  await expect(edit(page)).toBeVisible();
  await page.evaluate(() => {
    document.addEventListener('pointerdown', (event) => {
      const button = (event.target as Element).closest('button[aria-label="添加组件"]');
      if (button)
        button.setAttribute(
          'data-press-phase',
          button.closest('[data-action-island]')!.getAttribute('data-action-phase')!,
        );
    });
  });
  await edit(page).click();
  const add = toolbar(page).getByRole('button', { name: '添加组件', exact: true });
  await expect
    .poll(() =>
      add.evaluate((element) => {
        const phase = element.closest('[data-action-island]')!.getAttribute('data-action-phase');
        const slot = element.closest('[data-action-slot]')!;
        const progress = -new DOMMatrixReadOnly(getComputedStyle(slot).transform).f / 140;
        const box = element.getBoundingClientRect();
        const hit = document
          .elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
          ?.closest('button');
        return phase === 'opening' && progress > 0.95 && progress < 1.1 && hit === element;
      }),
    )
    .toBe(true);
  const from = await origin(add);
  try {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await expect(add).toHaveAttribute('data-press-phase', 'opening');
    await page.mouse.move(from.x - 20, from.y - 8, { steps: 2 });
    await expect(add).toHaveAttribute('data-dragging', 'true', { timeout: 500 });
    await settleFan(page, true);
    // Finishing the entrance must not replace listeners or drop pointer capture.
    await expect(add).toHaveAttribute('data-dragging', 'true');
    await page.mouse.move(from.x - 30, from.y - 12, { steps: 2 });
    await expect
      .poll(() =>
        add.locator('..').evaluate((element) => {
          const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
          return Math.hypot(matrix.e, matrix.f);
        }),
      )
      .toBeGreaterThan(1);
  } finally {
    await page.mouse.up();
  }
  await expect(add).not.toHaveAttribute('data-dragging');
  await expect(page.getByRole('dialog', { name: '添加小组件', exact: true })).toHaveCount(0);
});

test('the close button retains its red material while its internal press light follows a small drag', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await edit(page).click();
  await settleFan(page, true);
  const button = close(page);
  const from = await origin(button);
  const material = () =>
    button.evaluate((element) => {
      const style = getComputedStyle(element);
      return { color: style.backgroundColor, image: style.backgroundImage };
    });
  const red = await material();
  expect(red.color).not.toBe('rgba(255, 255, 255, 0.16)');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await expect(button).toHaveAttribute('data-glass-pressed', 'true');
  expect(await material()).toEqual(red);
  const sheen = button.locator(':scope > [data-glass-sheen]');
  await expect
    .poll(() => sheen.evaluate((element) => Number(getComputedStyle(element).opacity)))
    .toBeGreaterThan(0.7);
  const focus = await sheen.evaluate((element) => getComputedStyle(element).backgroundImage);
  await page.mouse.move(from.x + 18, from.y - 10, { steps: 5 });
  await expect(button).toHaveAttribute('data-dragging', 'true');
  expect(await material()).toEqual(red);
  await expect
    .poll(() => sheen.evaluate((element) => getComputedStyle(element).backgroundImage))
    .not.toBe(focus);
  const moved = await origin(button);
  expect(Math.hypot(moved.x - from.x, moved.y - from.y)).toBeLessThan(6.3);
  await testInfo.attach('close-retains-red-with-internal-press-light', {
    body: await button.screenshot(),
    contentType: 'image/png',
  });
  await page.mouse.up();
  await expect(sheen).toHaveCSS('opacity', '0');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  expect(await material()).toEqual(red);
});

test('closing the fan preserves unsaved edits and keyboard navigation follows its vertical order', async ({
  page,
}) => {
  await page.goto('/');
  await edit(page).click();
  await settleFan(page, true);
  const before = await page.locator('.widget').count();
  await page.getByRole('button', { name: '删除组件', exact: true }).first().click();
  await expect(page.locator('.widget')).toHaveCount(before - 1);
  const actions = toolbar(page).locator('button:visible:not(:disabled)');
  // Home and End are document order; directional keys must follow the rendered
  // top-to-bottom sequence, including the bottom close anchor.
  await actions.first().focus();
  await page.keyboard.press('End');
  await expect(actions.last()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(actions.first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(actions.last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(actions.first()).toBeFocused();
  // Clicking the visible close action is the reported regression path. Closing
  // must leave a readable dashboard, while retaining the draft for the next edit.
  await close(page).click();
  await settleFan(page, false);
  await expect(page.locator('.dashboard-grid')).not.toHaveClass(/editing/);
  await expect(page.locator('.widget-drag')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '删除组件', exact: true })).toHaveCount(0);
  await expect(page.locator('.react-resizable-handle:visible')).toHaveCount(0);
  const heading = page.locator('.widget-heading').first();
  const still = (await heading.boundingBox())!;
  await page.mouse.move(still.x + 60, still.y + still.height / 2);
  await page.mouse.down();
  await page.mouse.move(still.x + 160, still.y + still.height / 2 + 70, { steps: 5 });
  await page.mouse.up();
  const after = (await heading.boundingBox())!;
  expect(Math.hypot(after.x - still.x, after.y - still.y)).toBeLessThan(1);
  await expect(page.locator('.widget')).toHaveCount(before - 1);
  await edit(page).click();
  await settleFan(page, true);
  await expect(page.locator('.dashboard-grid')).toHaveClass(/editing/);
  await expect(page.locator('.widget')).toHaveCount(before - 1);
  await toolbar(page).getByRole('button', { name: '撤销', exact: true }).click();
  await expect(page.locator('.widget')).toHaveCount(before);
  await close(page).focus();
  await page.keyboard.press('Escape');
  await settleFan(page, false);
  await expect(edit(page)).toBeFocused();
});

test('reduced motion separates the circles instantly without a liquid bridge or drag displacement', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await edit(page).click();
  await settleFan(page, true);
  await expect(toolbar(page).locator('canvas[data-liquid-bridge]')).toBeHidden();
  await expectRoundActions(page);
  const add = toolbar(page).getByRole('button', { name: '添加组件', exact: true });
  const before = await origin(add);
  await page.mouse.move(before.x, before.y);
  await page.mouse.down();
  await page.mouse.move(before.x - 30, before.y - 20, { steps: 4 });
  const moved = await origin(add);
  expect(Math.hypot(moved.x - before.x, moved.y - before.y)).toBeLessThan(1);
  await page.mouse.up();
  await expect(page.getByRole('dialog', { name: '添加小组件', exact: true })).toHaveCount(0);
});
