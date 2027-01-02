import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';

export const appVersion: string = JSON.parse(
  readFileSync(new URL('../../../apps/desktop/src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
).version;

export async function expectAboutEntrance(page: Page, direction: 'vertical' | 'horizontal') {
  const hero = page.locator('.about-hero');
  await expect(hero).toHaveAttribute('data-motion', 'full');
  await expect(hero.locator('.about-version')).toHaveText('版本 v' + appVersion);
  // Seek the actual animations. Slow page loads must not skip the beginning of the reveal.
  const { mark, name, slogan, version } = await hero.evaluate((root) => {
    function measure(selector: string) {
      const part = root.querySelector(selector);
      const animation = part?.getAnimations()[0];
      if (!part || !animation?.effect) throw new Error('Missing entrance on ' + selector);
      animation.pause();
      const { delay, duration } = animation.effect.getTiming();
      const sample = (progress: number) => {
        animation.currentTime = delay + Number(duration) * progress;
        const style = getComputedStyle(part);
        const matrix = new DOMMatrixReadOnly(style.transform);
        return { x: matrix.m41, y: matrix.m42, opacity: Number(style.opacity) };
      };
      const frames = { delay, from: sample(0), halfway: sample(0.5), to: sample(1) };
      animation.finish();
      return frames;
    }
    return {
      mark: measure('.about-mark'),
      name: measure('.about-name'),
      slogan: measure('.about-slogan'),
      version: measure('.about-version'),
    };
  });
  expect(mark.delay).toBeLessThan(name.delay);
  expect(name.delay).toBeLessThan(slogan.delay);
  expect(slogan.delay).toBeLessThan(version.delay);
  const axis = direction === 'vertical' ? 'y' : 'x';
  const fixed = direction === 'vertical' ? 'x' : 'y';
  for (const { from, halfway, to } of [mark, name]) {
    expect(from[fixed]).toBe(0);
    expect(halfway[fixed]).toBe(0);
    expect(Math.abs(halfway[axis])).toBeLessThan(Math.abs(from[axis]));
    expect(Math.abs(halfway[axis])).toBeGreaterThan(0);
    expect(to).toEqual({ x: 0, y: 0, opacity: 1 });
  }
  expect(mark.from[axis]).toBeGreaterThan(0);
  expect(name.from[axis]).toBeLessThan(0);
  expect(name.from.opacity).toBe(0);
  expect(name.halfway.opacity).toBeGreaterThan(0);
  expect(name.halfway.opacity).toBeLessThan(1);
}
