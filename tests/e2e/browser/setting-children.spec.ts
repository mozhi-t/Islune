import { expect, test, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

// Render the exported shared components with a stateful parent. Browser previews
// deliberately cannot enable the Windows-only material; native tests cover that.
async function fixture(
  page: Page,
  options: { initialOpen?: boolean; hydrate?: boolean; animated?: boolean } = {},
) {
  await page.goto('/settings?section=appearance');
  await expect(page.getByRole('heading', { name: '外观', exact: true })).toBeVisible();
  await page.evaluate(async ({ initialOpen = false, hydrate = false, animated = true }) => {
    const resources = performance.getEntriesByType('resource');
    const source = (part: string) => resources.find((entry) => entry.name.includes(part))!.name;
    const [reactModule, domModule, ui] = await Promise.all([
      import(/* @vite-ignore */ source('/deps/react.js?')),
      import(/* @vite-ignore */ source('/deps/react-dom_client.js?')),
      import(/* @vite-ignore */ source('/packages/ui/src/index.tsx')),
    ]);
    const React = reactModule.default ?? reactModule;
    const { createRoot } = domModule.default ?? domModule;
    const h = React.createElement;
    const container = document.createElement('div');
    container.id = 'setting-child-fixture';
    container.style.cssText =
      'position:fixed;inset:90px 24px auto auto;width:min(720px,calc(100vw - 48px));padding:24px;background:white;z-index:900';
    document.body.append(container);
    const phases: string[] = [];
    Object.assign(container, { __phases: phases });
    new MutationObserver(() => {
      const phase = container.querySelector<HTMLElement>('.setting-children')?.dataset.revealPhase;
      if (phase) phases.push(phase);
    }).observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-reveal-phase'],
    });
    function Preview() {
      const [open, setOpen] = React.useState(hydrate ? false : initialOpen);
      const [visible, setVisible] = React.useState(true);
      React.useEffect(() => {
        if (hydrate) setOpen(initialOpen);
      }, []);
      return h(
        'div',
        null,
        h('button', { onClick: () => setVisible(!visible) }, '切换设置菜单'),
        visible
          ? h(
              ui.SettingGroup,
              { title: '界面与材质' },
              h(
                ui.SettingRow,
                {
                  title: '启用 Windows 云母材质',
                  description: '为标题栏和侧边栏添加柔和的壁纸色彩',
                },
                h(ui.Toggle, {
                  checked: open,
                  onChange: setOpen,
                  'aria-controls': 'preview-children',
                  'aria-expanded': open,
                }),
              ),
              h(
                ui.SettingChildren,
                { open, animated, id: 'preview-children', label: '云母材质子设置' },
                h(
                  ui.SettingRow,
                  { title: '着色程度', description: '调节壁纸色彩的显示强度' },
                  h(
                    'div',
                    { className: 'setting-slider-control' },
                    h(ui.Slider, { 'aria-label': '云母材质着色程度', defaultValue: 56 }),
                    h('output', { 'aria-hidden': true }, '56%'),
                  ),
                ),
              ),
              h(ui.SettingRow, { title: '界面背景', description: '页面采用纯白背景' }),
            )
          : h('p', null, '其他设置'),
      );
    }
    createRoot(container).render(h(Preview));
  }, options);
  const root = page.locator('#setting-child-fixture');
  await expect(root.locator('.setting-children')).toHaveAttribute(
    'data-reveal-phase',
    options.initialOpen ? 'open' : 'closed',
  );
  return root;
}

test('material tint slider has a long track and a separate aligned readout', async ({ page }) => {
  const root = await fixture(page, { initialOpen: true, animated: false });
  const control = root.locator('.setting-slider-control');
  const slider = (await control.locator('.islune-slider').boundingBox())!;
  const output = (await control.locator('output').boundingBox())!;
  expect(slider.width).toBeGreaterThanOrEqual(240);
  expect(output.x - slider.x - slider.width).toBeGreaterThanOrEqual(15);
  expect(Math.abs(slider.y + slider.height / 2 - output.y - output.height / 2)).toBeLessThanOrEqual(
    1,
  );
  await page.screenshot({
    path: '.test-runtime/settings-slider-round3.png',
    animations: 'disabled',
  });
  await control.getByRole('slider').focus();
  await page.keyboard.press('ArrowRight');
  await expect(control.getByRole('slider')).toHaveValue('57');
});

for (const hydrate of [false, true]) {
  test(`an enabled child appears immediately ${hydrate ? 'after preferences load' : 'on first mount'}`, async ({
    page,
  }) => {
    const root = await fixture(page, { initialOpen: true, hydrate, animated: !hydrate });
    const phases = await root.evaluate(
      (element) => (element as HTMLElement & { __phases: string[] }).__phases,
    );
    expect(phases.length).toBeGreaterThan(0);
    expect(phases.every((phase) => phase === 'open' || (hydrate && phase === 'closed'))).toBe(true);
    expect(phases.at(-1)).toBe('open');
    await expect(root.locator('.setting-children-inner')).toHaveCSS('filter', 'blur(0px)');
    await expect(root.locator('.setting-children-inner')).toHaveCSS(
      'transform',
      'matrix(1, 0, 0, 1, 0, 0)',
    );
  });
}

test('returning to a menu does not replay a user-triggered reveal', async ({ page }) => {
  const root = await fixture(page);
  await root.getByRole('switch').press('Space');
  await expect(root.locator('.setting-children')).toHaveAttribute('data-reveal-phase', 'open');
  await root.evaluate((element) => {
    (element as HTMLElement & { __phases: string[] }).__phases.length = 0;
  });
  await root.getByRole('button', { name: '切换设置菜单' }).click();
  await expect(root.locator('.setting-children')).toHaveCount(0);
  await root.getByRole('button', { name: '切换设置菜单' }).click();
  await expect(root.locator('.setting-children')).toHaveAttribute('data-reveal-phase', 'open');
  const phases = await root.evaluate(
    (element) => (element as HTMLElement & { __phases: string[] }).__phases,
  );
  expect(phases.length).toBeGreaterThan(0);
  expect(phases.every((phase) => phase === 'open')).toBe(true);
});

test('dependent settings pop with a spring, clear their blur and separate the indented row with a straight guide', async ({
  page,
}) => {
  const root = await fixture(page);
  const { frames, timeline } = await root.evaluate(async (container) => {
    const shell = container.querySelector<HTMLElement>('.setting-children')!;
    const content = shell.firstElementChild!;
    const sample = () => {
      const style = getComputedStyle(content);
      return {
        scale: new DOMMatrixReadOnly(style.transform).a,
        blur: Number.parseFloat(style.filter.slice(5)) || 0,
      };
    };
    const frame = () => ({ ...sample(), height: shell.getBoundingClientRect().height });
    const frames = [frame()];
    container.querySelector<HTMLInputElement>('[role="switch"]')!.click();
    await Promise.resolve();

    // A busy renderer can skip the entire overshoot between two paints. Read the
    // actual content effects at fixed times, then restore them before the next paint.
    const effects = content.getAnimations().map((animation) => ({
      animation,
      time: animation.currentTime,
      duration: Number(animation.effect!.getComputedTiming().duration),
    }));
    const timeline = [];
    for (const { animation } of effects) animation.pause();
    try {
      const end = Math.max(...effects.map(({ duration }) => duration));
      for (let ms = 0; ms < end; ms += 10) {
        for (const { animation, duration } of effects)
          animation.currentTime = Math.min(ms, duration);
        timeline.push({ ms, ...sample() });
      }
    } finally {
      for (const { animation, time } of effects) {
        animation.currentTime = time;
        animation.play();
      }
    }
    // Height is driven separately in JavaScript. Keep sampling real layout and
    // the final rendered scale/blur while all three animations play together.
    const start = performance.now();
    do {
      await new Promise(requestAnimationFrame);
      frames.push(frame());
    } while (performance.now() - start < 450);
    return { frames, timeline };
  });
  await mkdir('test-results/setting-children', { recursive: true });
  await writeFile(
    'test-results/setting-children/spring-frames.json',
    JSON.stringify({ frames, timeline }, null, 2),
  );
  expect(frames[0]!.scale).toBeCloseTo(0.9, 2);
  expect(Math.max(...timeline.map((frame) => frame.scale))).toBeGreaterThan(1.007);
  expect(frames.at(-1)!.scale).toBeCloseTo(1, 3);
  expect(timeline.some((frame) => frame.blur > 0.1 && frame.blur < 5.9)).toBe(true);
  expect(frames.at(-1)!.blur).toBe(0);
  // Space opens without bouncing adjacent settings along with the popup.
  for (let index = 1; index < frames.length; index++)
    expect(frames[index]!.height).toBeGreaterThanOrEqual(frames[index - 1]!.height - 0.1);
  const shell = root.locator('.setting-children');
  await expect(shell).toHaveAttribute('data-reveal-phase', 'open');
  // Opening must reveal the complete row, including the shared recipe's bottom inset.
  const height = await shell.evaluate((element) => {
    const row = element.querySelector<HTMLElement>('.setting-row')!;
    return {
      visible: element.getBoundingClientRect().height,
      row: row.getBoundingClientRect().height,
    };
  });
  expect(height.row).toBeGreaterThanOrEqual(60);
  expect(height.visible).toBeCloseTo(height.row + 8, 1);
  expect(await shell.evaluate((element) => element.style.height)).toBe('auto');
  const parent = (await root.locator('.setting-row').first().boundingBox())!;
  const child = (await root.getByRole('slider').boundingBox())!;
  const indentation = await root.locator('.setting-children-content').evaluate((element) => {
    return (
      element.getBoundingClientRect().x -
      element.closest('.setting-children')!.getBoundingClientRect().x
    );
  });
  expect(indentation).toBe(28);
  expect(child.y).toBeGreaterThan(parent.y + parent.height);
  await expect(root.locator('.setting-children-guide path')).toHaveAttribute('d', 'M10 1v22');
  await expect(root.locator('.setting-children-guide')).toHaveCSS('width', '20px');
  await expect(root.locator('.setting-children-guide')).toHaveCSS('height', '24px');
  const guide = (await root.locator('.setting-children-guide').boundingBox())!;
  const label = (await root
    .locator('.setting-children-content .setting-row > div')
    .first()
    .boundingBox())!;
  const group = (await shell.boundingBox())!;
  expect(Math.abs(guide.y + guide.height / 2 - (label.y + label.height / 2))).toBeLessThan(0.5);
  expect(guide.x + guide.width / 2 - group.x).toBeCloseTo(indentation / 2, 1);
  const divider = await shell.evaluate((element) => {
    const style = getComputedStyle(element, '::after');
    return { height: style.height, width: style.width, background: style.backgroundColor };
  });
  expect(divider.height).toBe('1px');
  expect(divider.background).toBe('rgb(235, 235, 236)');
  expect(Number.parseFloat(divider.width)).toBeCloseTo((await shell.boundingBox())!.width, 1);
  expect(await shell.getAttribute('inert')).toBeNull();
  await root.screenshot({ path: 'test-results/setting-children/open.png' });
});

test('rapid reversal starts at the current presentation and closed children leave keyboard navigation', async ({
  page,
}) => {
  const root = await fixture(page);
  const interruption = await root.evaluate(async (container) => {
    const toggle = container.querySelector<HTMLInputElement>('[role="switch"]')!;
    const shell = container.querySelector<HTMLElement>('.setting-children')!;
    const content = shell.firstElementChild!;
    const next = () => new Promise(requestAnimationFrame);
    toggle.click();
    await next();
    await next();
    await next();
    const beforeStyle = getComputedStyle(content);
    const before = new DOMMatrixReadOnly(beforeStyle.transform).a;
    const beforeBlur = Number.parseFloat(beforeStyle.filter.slice(5));
    const beforeOpacity = Number(beforeStyle.opacity);
    toggle.click();
    await next();
    const afterStyle = getComputedStyle(content);
    const after = new DOMMatrixReadOnly(afterStyle.transform).a;
    const afterBlur = Number.parseFloat(afterStyle.filter.slice(5));
    const afterOpacity = Number(afterStyle.opacity);
    toggle.click();
    return { before, after, beforeBlur, afterBlur, beforeOpacity, afterOpacity };
  });
  expect(interruption.before).toBeGreaterThan(0.9);
  expect(Math.abs(interruption.after - interruption.before)).toBeLessThan(0.04);
  expect(Math.abs(interruption.afterBlur - interruption.beforeBlur)).toBeLessThan(1.5);
  expect(Math.abs(interruption.afterOpacity - interruption.beforeOpacity)).toBeLessThan(0.25);
  const shell = root.locator('.setting-children');
  await expect(shell).toHaveAttribute('data-reveal-phase', 'open');
  const toggle = root.getByRole('switch');
  await root.getByRole('slider').focus();
  await toggle.evaluate((element: HTMLInputElement) => element.click());
  await expect(toggle).toBeFocused();
  await expect(shell).toHaveAttribute('inert', '');
  await expect(shell).toHaveAttribute('aria-hidden', 'true');
  await expect(shell).toHaveAttribute('data-reveal-phase', 'closed');
  await expect(shell).toHaveCSS('height', '0px');
  await expect(shell).toHaveCSS('visibility', 'hidden');
  expect(await shell.evaluate((element) => getComputedStyle(element, '::after').visibility)).toBe(
    'hidden',
  );
  await expect(root.getByRole('slider')).toHaveCount(0);
});

test('the child row fits compact layouts and positions its straight guide in RTL', async ({
  page,
}) => {
  await page.setViewportSize({ width: 500, height: 700 });
  const root = await fixture(page);
  await root.getByRole('switch').press('Space');
  await expect(root.locator('.setting-children')).toHaveAttribute('data-reveal-phase', 'open');
  expect(await root.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const label = root.locator('.setting-children-content strong');
  const slider = root.getByRole('slider');
  expect((await slider.boundingBox())!.y).toBeGreaterThan((await label.boundingBox())!.y);
  await root.evaluate((element) => element.setAttribute('dir', 'rtl'));
  const inset = await root.locator('.setting-children-content').evaluate((element) => {
    return (
      element.closest('.setting-children')!.getBoundingClientRect().right -
      element.getBoundingClientRect().right
    );
  });
  expect(inset).toBe(28);
  const guide = (await root.locator('.setting-children-guide').boundingBox())!;
  const group = (await root.locator('.setting-children').boundingBox())!;
  expect(group.x + group.width - (guide.x + guide.width / 2)).toBeCloseTo(inset / 2, 1);
});

for (const preference of ['application', 'system'] as const) {
  test(`the ${preference} reduced-motion preference settles an in-flight popup immediately`, async ({
    page,
  }) => {
    const root = await fixture(page);
    await root.getByRole('switch').press('Space');
    if (preference === 'system') await page.emulateMedia({ reducedMotion: 'reduce' });
    else await page.locator('html').evaluate((element) => element.classList.add('reduce-motion'));
    await expect(root.locator('.setting-children')).toHaveAttribute('data-reveal-phase', 'open');
    await expect(root.locator('.setting-children-inner')).toHaveCSS('filter', 'blur(0px)');
    await root.getByRole('switch').press('Space');
    await expect(root.locator('.setting-children')).toHaveAttribute('data-reveal-phase', 'closed');
    await expect(root.locator('.setting-children')).toHaveCSS('height', '0px');
  });
}
