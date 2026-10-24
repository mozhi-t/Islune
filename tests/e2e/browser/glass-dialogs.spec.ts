import { expect, test, type Locator, type Page } from '@playwright/test';

async function openSubscription(page: Page) {
  await page.goto('/subscriptions');
  const trigger = page
    .getByRole('toolbar', { name: '订阅与开销操作', exact: true })
    .getByRole('button', { name: '添加订阅', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '添加订阅', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('data-dialog-phase', 'open');
  return { dialog, trigger };
}

async function expectPill(button: Locator) {
  const geometry = await button.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return { width: bounds.width, height: bounds.height, radius: parseFloat(style.borderRadius) };
  });
  expect(geometry.height).toBeGreaterThanOrEqual(44);
  expect(geometry.width / geometry.height).toBeGreaterThanOrEqual(1.7);
  expect(geometry.radius).toBeGreaterThanOrEqual(geometry.height / 2);
}

async function expectGlassSurface(dialog: Locator) {
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('data-dialog-phase', 'open');
  const lens = dialog.locator(':scope > .dialog-lens');
  await expect(lens).toHaveCount(1);
  await expect(lens).toHaveAttribute('data-glass-renderer', 'tiled');
  const material = await lens.evaluate((element) => {
    const style = getComputedStyle(element);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    context.fillStyle = style.backgroundColor;
    context.fillRect(0, 0, 1, 1);
    return {
      radius: parseFloat(style.borderRadius),
      alpha: context.getImageData(0, 0, 1, 1).data[3],
      filters: Array.from(element.querySelectorAll('*'))
        .map((child) => getComputedStyle(child).backdropFilter)
        .filter((value) => /url\(/.test(value)),
      tileCount: Array.from(element.querySelectorAll('[data-glass-tile]')).filter((tile) => {
        const rect = tile.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }).length,
      width: element.clientWidth,
      scrollWidth: element.scrollWidth,
    };
  });
  expect(material.radius).toBeGreaterThanOrEqual(36);
  expect(material.alpha).toBeGreaterThan(0);
  expect(material.alpha).toBeLessThan(255);
  expect(material.tileCount).toBeGreaterThan(0);
  expect(material.filters).toHaveLength(material.tileCount);
  expect(material.filters.every((filter) => /url\(/.test(filter))).toBe(true);
  expect(material.scrollWidth).toBeLessThanOrEqual(material.width + 1);
  // The glass is an empty optical sibling. Text and focus are in an unfiltered,
  // full-size interior rather than being stretched with the animated droplet.
  expect((await lens.innerText()).trim()).toBe('');
  await expect(lens.locator('button, input, h2, p')).toHaveCount(0);
  await expect(dialog.locator('.dialog-interior')).toHaveCSS('filter', 'none');
}

async function assertBluePrimary(button: Locator) {
  const colors = await button.evaluate((element) => {
    const style = getComputedStyle(element);
    const channels = (color: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const context = canvas.getContext('2d')!;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    };
    return { foreground: channels(style.color), background: channels(style.backgroundColor) };
  });
  expect(colors.foreground.slice(0, 3)).toEqual([255, 255, 255]);
  expect(colors.background[2]).toBeGreaterThan(colors.background[0]! + 60);
  expect(colors.background[2]).toBeGreaterThan(colors.background[1]! + 30);
  expect(colors.background[3]).toBeGreaterThanOrEqual(240);
}

async function requestConfirmation(page: Page) {
  await page.evaluate(async () => {
    const source = performance
      .getEntriesByType('resource')
      .find((entry) => /\/packages\/ui\/src\/index\.tsx(?:\?|$)/.test(entry.name))!.name;
    const { confirmDialog } = await import(/* @vite-ignore */ source);
    const probe = window as unknown as {
      __glassConfirmProbe?: { results: boolean[]; confirmed: number };
    };
    probe.__glassConfirmProbe ??= { results: [], confirmed: 0 };
    // Exercise the shipped async API and DialogHost without adding a fake IPC
    // bridge. The desktop business test separately verifies SQLite cancellation.
    void confirmDialog({
      title: '确认当前操作？',
      description: '取消和 Escape 都必须保留当前内容，只有确认后才能执行操作。',
      confirmLabel: '确认操作',
      cancelLabel: '保留内容',
      variant: 'danger',
    }).then((accepted: boolean) => {
      probe.__glassConfirmProbe!.results.push(accepted);
      if (accepted) probe.__glassConfirmProbe!.confirmed++;
    });
  });
  return page.getByRole('dialog', { name: '确认当前操作？', exact: true });
}

async function confirmationProbe(page: Page) {
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __glassConfirmProbe: { results: boolean[]; confirmed: number };
        }
      ).__glassConfirmProbe,
  );
}

for (const viewport of [
  { width: 1440, height: 1000 },
  { width: 780, height: 600 },
]) {
  test(`glass form has a large rounded shell, blue primary and fixed pill actions at ${viewport.width}x${viewport.height}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const { dialog, trigger } = await openSubscription(page);
    await expectGlassSurface(dialog);
    await dialog.getByRole('textbox', { name: '服务名称', exact: true }).fill('玻璃弹窗布局检查');
    const footer = dialog.locator('.dialog-footer');
    await expect(footer).toBeVisible();
    const cancel = footer.getByRole('button', { name: '取消', exact: true });
    const primary = footer.getByRole('button', { name: '保存订阅', exact: true });
    await expect(primary).toBeEnabled();
    expect(
      await primary.evaluate((element) => {
        const button = element as HTMLButtonElement;
        const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[required]');
        return button.form !== null && button.form === input?.form;
      }),
    ).toBe(true);
    await expectPill(cancel);
    await expectPill(primary);
    await assertBluePrimary(primary);
    const body = dialog.locator('.dialog-body');
    const before = (await footer.boundingBox())!;
    await body.evaluate((element) => (element.scrollTop = element.scrollHeight));
    const after = (await footer.boundingBox())!;
    expect(after.y).toBeCloseTo(before.y, 1);
    await expect(cancel).toBeVisible();
    await expect(primary).toBeVisible();
    await testInfo.attach(`glass-dialog-${viewport.width}`, {
      body: await dialog.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await cancel.click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });
}

test('modal traps keyboard focus, Escape closes it and returns focus to its trigger', async ({
  page,
}) => {
  const { dialog, trigger } = await openSubscription(page);
  for (let index = 0; index < 22; index++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  }
  const close = dialog.getByRole('button', { name: '关闭', exact: true });
  await close.focus();
  await page.keyboard.press('Shift+Tab');
  expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('nested in-app confirmations cancel safely, restore their parent and confirm exactly once', async ({
  page,
}) => {
  let browserDialogs = 0;
  page.on('dialog', async (dialog) => {
    browserDialogs++;
    await dialog.dismiss();
  });
  const { dialog: parent } = await openSubscription(page);
  const name = parent.getByRole('textbox', { name: '服务名称', exact: true });
  await name.fill('尚未保存的订阅');
  await name.focus();
  let confirmation = await requestConfirmation(page);
  await expectGlassSurface(confirmation);
  const cancel = confirmation.getByRole('button', { name: '保留内容', exact: true });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(confirmation).toBeHidden();
  await expect(parent).toBeVisible();
  await expect(name).toHaveValue('尚未保存的订阅');
  await expect(name).toBeFocused();
  await expect.poll(() => confirmationProbe(page)).toEqual({ results: [false], confirmed: 0 });

  confirmation = await requestConfirmation(page);
  await expect(confirmation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
  await expect(parent).toBeVisible();
  await expect(name).toBeFocused();
  await expect
    .poll(() => confirmationProbe(page))
    .toEqual({ results: [false, false], confirmed: 0 });

  confirmation = await requestConfirmation(page);
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: '确认操作', exact: true }).click();
  await expect(confirmation).toBeHidden();
  await expect
    .poll(() => confirmationProbe(page))
    .toEqual({
      results: [false, false, true],
      confirmed: 1,
    });
  await expect(name).toHaveValue('尚未保存的订阅');
  expect(browserDialogs).toBe(0);
});

test('glass dialogs preserve opaque and reduced-motion accessibility fallbacks', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 780, height: 600 });
  const { dialog } = await openSubscription(page);
  await expectGlassSurface(dialog);
  const lens = dialog.locator('.dialog-lens');
  for (const fallback of ['reduce-transparency', 'high-contrast']) {
    await page.locator('html').evaluate((element, fallback) => {
      element.classList.remove('reduce-transparency', 'high-contrast');
      element.classList.add(fallback);
    }, fallback);
    await expect(lens).toHaveCSS('backdrop-filter', 'none');
    await expect
      .poll(() => lens.evaluate((element) => getComputedStyle(element, '::before').display))
      .toBe('none');
    await expect
      .poll(() =>
        lens.evaluate((element) =>
          Array.from(element.querySelectorAll('*')).some((child) =>
            /url\(/.test(getComputedStyle(child).backdropFilter),
          ),
        ),
      )
      .toBe(false);
    const readColors = () =>
      lens.evaluate((element) => {
        const style = getComputedStyle(element);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d')!;
        context.fillStyle = style.backgroundColor;
        context.fillRect(0, 0, 1, 1);
        return {
          alpha: context.getImageData(0, 0, 1, 1).data[3],
          duration: Math.max(
            ...style.animationDuration
              .split(',')
              .map((value) => parseFloat(value) * (value.trim().endsWith('ms') ? 0.001 : 1)),
          ),
        };
      });
    await expect.poll(async () => (await readColors()).alpha).toBe(255);
    const colors = await readColors();
    expect(colors.duration).toBeLessThanOrEqual(0.001);
    for (const action of await dialog.locator('.dialog-footer button').all())
      await expectPill(action);
    await expect(dialog.getByRole('textbox', { name: '服务名称', exact: true })).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
