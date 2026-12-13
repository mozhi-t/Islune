import { expect, test, type Page } from '@playwright/test';

async function mockPreferences(page: Page) {
  await page.addInitScript(() => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 1,
        async invoke(command: string, args: { key?: string; value?: unknown } = {}) {
          switch (command) {
            case 'plugin:event|listen':
              return 1;
            case 'privacy_password_status':
              return { enabled: false, locked: false };
            case 'plugin_list':
              return [];
            case 'setting_get':
              return args.key === 'onboarding.completed'
                ? true
                : JSON.parse(sessionStorage.getItem(args.key ?? '') ?? 'null');
            case 'setting_set':
              sessionStorage.setItem(args.key ?? '', JSON.stringify(args.value));
              return null;
            default:
              return null;
          }
        },
      },
    });
  });
}

test('theme choices reveal the window and follow live system changes', async ({ page }, info) => {
  await mockPreferences(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/settings?section=appearance');
  const root = page.locator('html');
  const cards = page.locator('.theme-choice');
  await expect(page.getByRole('radio', { name: '浅色' })).toBeEnabled();
  await expect(page.getByRole('radio', { name: '浅色' })).toBeChecked();

  await page.evaluate(() => {
    const root = document.documentElement;
    const animate = root.animate.bind(root);
    root.animate = (frames, options) => {
      const motion = animate(frames, options);
      if (
        (options as KeyframeAnimationOptions)?.pseudoElement ===
        '::view-transition-image-pair(root)'
      ) {
        const effect = motion.effect as KeyframeEffect;
        motion.pause();
        motion.currentTime = 45;
        root.dataset.revealDuration = String(effect.getTiming().duration);
      }
      return motion;
    };
  });
  for (const [title, chance, corner, theme] of [
    ['深色', 0.125, '0% 0%', 'dark'],
    ['浅色', 0.375, '100% 0%', 'light'],
    ['深色', 0.625, '0% 100%', 'dark'],
    ['跟随系统', 0.875, '100% 100%', 'light'],
  ] as const) {
    await page.evaluate((value) => (Math.random = () => value), chance);
    await cards.filter({ hasText: title }).click();
    await expect(root).toHaveAttribute('data-reveal-duration', '420');
    await expect
      .poll(() =>
        root.evaluate((node) => getComputedStyle(node, '::view-transition-new(root)').clipPath),
      )
      .toMatch(new RegExp(`^circle\\([\\d.]+px at ${corner}\\)$`));
    const { clip, mask } = await root.evaluate((node) => ({
      clip: getComputedStyle(node, '::view-transition-new(root)').clipPath,
      mask: getComputedStyle(node, '::view-transition-old(root)').maskImage,
    }));
    const radius = clip.match(/[\d.]+px/)?.[0];
    expect(Number.parseFloat(radius ?? '')).toBeGreaterThan(0);
    expect(mask).toContain(`radial-gradient(circle at ${corner},`);
    expect(mask.match(/[\d.]+px/g)).toEqual([radius, radius]);
    await page.evaluate(() => {
      document
        .getAnimations()
        .find(
          (animation) =>
            animation.playState === 'paused' &&
            (animation.effect as KeyframeEffect)?.pseudoElement ===
              '::view-transition-image-pair(root)',
        )
        ?.finish();
    });
    await expect(root).toHaveAttribute('data-theme', theme);
    await expect(root).not.toHaveAttribute('data-theme-reveal');
  }

  await page.getByRole('switch', { name: '减少动态效果' }).press('Space');
  await expect(root).toHaveClass(/reduce-motion/);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect(root).not.toHaveAttribute('data-theme-reveal');
  await page.reload();
  await expect(page.getByRole('radio', { name: '跟随系统' })).toBeChecked();
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('main.content')).toHaveCSS('background-color', 'rgb(24, 26, 31)');
  await page.screenshot({ path: info.outputPath('appearance-dark.png') });
});

test('theme accent presets and custom colors persist independently', async ({ page }, info) => {
  await mockPreferences(page);
  await page.setViewportSize({ width: 780, height: 600 });
  await page.goto('/settings?section=appearance');
  const select = page.locator('#setting-accent-color').getByRole('button', { name: /主题色/ });
  const root = page.locator('html');
  const blue = 'rgb(8, 106, 216)';
  const violet = 'rgb(121, 81, 199)';
  await expect(root).toHaveCSS('--accent', blue);
  await select.click();
  await expect(page.getByRole('option')).toHaveCount(7);
  await page.screenshot({ path: info.outputPath('appearance-presets.png') });
  await root.evaluate((node) => {
    const pauseAccent = (event: TransitionEvent) => {
      if (event.target !== node || event.propertyName !== '--accent') return;
      node.removeEventListener('transitionrun', pauseAccent);
      const transition = node
        .getAnimations()
        .find(
          (animation) =>
            animation instanceof CSSTransition && animation.transitionProperty === '--accent',
        );
      if (!transition) return;
      transition.pause();
      transition.currentTime = Number(transition.effect?.getTiming().duration) / 2;
    };
    node.addEventListener('transitionrun', pauseAccent);
  });
  await page.getByRole('option', { name: '紫色' }).click();
  await expect(select).toContainText('紫色');
  await expect
    .poll(async () => {
      const color = await root.evaluate((node) =>
        getComputedStyle(node).getPropertyValue('--accent'),
      );
      return color !== blue && color !== violet;
    })
    .toBe(true);
  await root.evaluate((node) => node.getAnimations().forEach((animation) => animation.finish()));
  await expect(root).toHaveCSS('--accent', violet);

  await select.click();
  await page.getByRole('option', { name: '自定义颜色' }).click();
  const picker = page.getByRole('dialog', { name: '自定义主题色' });
  await expect(picker).toBeVisible();
  await expect(picker).toHaveAttribute('data-slot', 'color-picker-popover');
  await expect(picker).toHaveAttribute('data-placement', 'left');
  await expect(page.locator('.islune-dialog-backdrop')).toHaveCount(0);
  await expect(picker.getByRole('button', { name: '应用颜色' })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('appearance-picker.png'), animations: 'disabled' });
  await picker.getByRole('button', { name: '取消', exact: true }).click();
  await expect(select).toContainText('紫色');
  await expect(select).toBeFocused();
  await select.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  const hex = picker.getByRole('textbox', { name: '十六进制颜色' });
  await hex.fill('#604090');
  await picker.getByRole('button', { name: '应用颜色' }).click();
  await expect(select).toContainText('自定义颜色');
  await expect(root).toHaveCSS('--accent', 'rgb(96, 64, 144)');
  await page.reload();
  await expect(root).toHaveCSS('--accent', 'rgb(96, 64, 144)');
  await page.getByRole('button', { name: '编辑自定义颜色' }).click();
  await expect(hex).toHaveValue(/#604090/i);

  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await select.click();
  await page.getByRole('option', { name: '蓝色' }).click();
  await expect(root).toHaveCSS('--accent', blue);
  expect(await root.evaluate((node) => node.getAnimations().length)).toBe(0);
});
