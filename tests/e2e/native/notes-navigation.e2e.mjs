import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeOnboarding, navigate } from './helpers.mjs';
import {
  observeNavigationPresses,
  finishNavigationPresses,
  navigationPressIssues,
  observeNavigationDrag,
  finishNavigationDrag,
  navigationRecoveryIssues,
} from '../navigation-motion.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
describe('notes navigation in real Windows WebView2', () => {
  before(async () => {
    await completeOnboarding();
    await navigate('/notes');
    await $('.glass-segmented').waitForDisplayed();
  });
  it('does not recoil on initial press, release or a quick re-grab', async () => {
    const point = await browser.execute(() => {
      const box = document.querySelector('.glass-segmented [role="tab"]').getBoundingClientRect();
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    });
    await browser.execute(observeNavigationPresses);
    await browser.performActions([
      {
        type: 'pointer',
        id: 'navigation',
        parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', duration: 0, origin: 'viewport', ...point },
          ...[45, 150, 700].flatMap((releasePause) => [
            { type: 'pointerDown', button: 0 },
            { type: 'pause', duration: 700 },
            { type: 'pointerUp', button: 0 },
            { type: 'pause', duration: releasePause },
          ]),
        ],
      },
    ]);
    await browser.releaseActions();
    const capture = await browser.execute(finishNavigationPresses);
    await mkdir(join(root, '.test-runtime'), { recursive: true });
    await writeFile(
      join(root, '.test-runtime/native-navigation-press-cycles.json'),
      JSON.stringify(capture),
    );
    assert.deepEqual(navigationPressIssues(capture), []);
  });
  it('settles a drag in the middle of the rail without reversing its shape or position', async () => {
    const point = await browser.execute(() => {
      const box = document.querySelector('.glass-segmented [role="tab"]').getBoundingClientRect();
      return {
        x: Math.round(box.x + box.width / 2),
        y: Math.round(box.y + box.height / 2),
        distance: Math.round(box.width * 0.6),
      };
    });
    await browser.performActions([
      {
        type: 'pointer',
        id: 'navigation',
        parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', duration: 0, origin: 'viewport', x: point.x, y: point.y },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 700 },
        ],
      },
    ]);
    await browser.execute(observeNavigationDrag);
    await browser.performActions([
      {
        type: 'pointer',
        id: 'navigation',
        parameters: { pointerType: 'mouse' },
        actions: [
          {
            type: 'pointerMove',
            duration: 80,
            origin: 'viewport',
            x: point.x + point.distance,
            y: point.y,
          },
          { type: 'pause', duration: 1050 },
        ],
      },
    ]);
    const capture = await browser.execute(finishNavigationDrag);
    const { frames } = capture;
    await writeFile(
      join(root, '.test-runtime/native-navigation-drag-stop.json'),
      JSON.stringify(capture),
    );
    assert.deepEqual(navigationRecoveryIssues(capture), []);
    assert.ok(frames.length > 15, 'Capture the actual drag and stop frames');
    assert.ok(
      Math.max(...frames.map((frame) => frame.x)) <= point.distance + 0.01,
      'Do not overshoot the mid-rail destination',
    );
    assert.ok(
      Math.min(...frames.map((frame) => frame.sx)) >= 1.495,
      'Do not recoil into a horizontal squash',
    );
    assert.ok(
      Math.max(...frames.map((frame) => frame.sy)) <= 1.505,
      'Do not recoil into a vertical stretch',
    );
    assert.ok(Math.max(...frames.map((frame) => frame.sx)) > 1.51, 'Keep the velocity stretch');
    for (let index = 1; index < frames.length; index++)
      assert.ok(
        frames[index].x >= frames[index - 1].x - 0.00002,
        'Do not reverse while approaching the stop',
      );
    const last = frames.at(-1);
    assert.ok(Math.abs(last.x - point.distance) < 0.01);
    assert.equal(last.sx, 1.5);
    assert.equal(last.sy, 1.5);
    await browser.saveScreenshot(join(root, '.test-runtime/native-navigation-drag-stopped.png'));
    await browser.releaseActions();
  });
});
