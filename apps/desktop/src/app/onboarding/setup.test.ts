import { describe, expect, it } from 'vitest';
import { pendingSetup, pluginPlan, previewCatalog, resumeStep, steps } from './setup';
import { tourLayout, tourPrompt, tourSteps, tourTravel } from './tour';
import { practiceSnapshot, startTour, tourReducer } from './tourSession';

describe('first launch', () => {
  it('never treats an upgrade, a missing key or a completed setup as a new workspace', () => {
    expect(pendingSetup(null, null)).toBeNull();
    expect(pendingSetup(null, 'plugins')).toBeNull();
    expect(pendingSetup(false, null)).toBeNull();
    expect(pendingSetup(false, 'legacy')).toBeNull();
    expect(pendingSetup(true, 'complete')).toBeNull();
    expect(pendingSetup(false, 'plugins')).toEqual({ step: 'plugins' });
    expect(pendingSetup(false, 'complete')).toEqual({ step: 'complete' });
  });

  it('resumes the editor, verification or final pages after a window handoff', () => {
    expect(resumeStep(null, false)).toBe('welcome');
    expect(resumeStep('add', false)).toBe('storage');
    expect(resumeStep('storage', false)).toBe('storage');
    expect(resumeStep('plugins', true)).toBe('storage');
    expect(resumeStep('plugins', false)).toBe('plugins');
    expect(resumeStep('complete', false)).toBe('complete');
    expect(steps.slice(-3)).toEqual(['storage', 'plugins', 'complete']);
  });

  it('offers optional packages only for new sources and never reinstalls a completed package', () => {
    const empty = previewCatalog('empty');
    expect(pluginPlan(empty, [])).toMatchObject({ restoring: false, available: empty.offers });
    const existing = previewCatalog('existing');
    existing.remote.push('demo.notes', 'example.third-party');
    const plan = pluginPlan(existing, ['demo.notes']);
    expect(plan.restoring).toBe(true);
    expect(plan.available.map(({ id }) => id)).toEqual(['demo.fragments', 'demo.task-list']);
    expect(plan.unavailable).toEqual(['example.third-party']);
    expect(pluginPlan(existing, existing.remote)).toEqual({
      restoring: true,
      available: [],
      unavailable: [],
    });
    expect(pluginPlan({ ...existing, offers: null }, []).unavailable).toEqual([
      ...new Set(existing.remote),
    ]);
  });
});

describe('guided tour', () => {
  it('reflects configured shortcuts and omits unavailable home targets', () => {
    const visible = tourSteps(true, 'Ctrl + E', 'Ctrl + J');
    expect(visible.find((step) => step.target?.includes('search'))?.text).toContain('Ctrl + E');
    expect(visible.find((step) => step.target?.includes('search'))?.text).toContain('Ctrl + J');
    expect(tourSteps(false, 'Ctrl + E', 'Ctrl + J').map((step) => step.page)).toEqual([
      'search',
      'notifications',
      'settings',
      'plugins',
      'sync',
      'privacy',
      'shortcuts',
      'done',
    ]);
  });

  it('ends without a target and only asks users to return home when it is available', () => {
    const done = tourSteps(true, 'Ctrl + E', 'Ctrl + J').at(-1)!;
    expect(tourPrompt(done, '/settings', '?section=shortcuts')).toMatchObject({
      action: 'click',
      target: '[data-nav-key="/"]',
    });
    expect(tourPrompt(done, '/', '').target).toBeNull();
    const hidden = tourSteps(false, 'Ctrl + E', 'Ctrl + J').at(-1)!;
    expect(tourPrompt(hidden, '/settings', '?section=shortcuts').target).toBeNull();
  });

  it('waits for the actual route in both directions before highlighting a settings row', () => {
    const steps = tourSteps(true, 'Ctrl + K', 'Ctrl + N');
    const sync = steps.find((step) => step.page === 'sync')!;
    expect(tourPrompt(sync, '/', '').target).toContain('href="/settings"');
    for (const current of ['?section=privacy', '?section=plugins', '?q=test']) {
      expect(tourPrompt(sync, '/settings', current)).toMatchObject({
        action: 'click',
        target: '[data-tour-section="sync"]',
      });
    }
    expect(tourPrompt(sync, '/settings', '?section=sync')).toBe(sync);
    expect(tourPrompt(steps[1], '/settings', '?section=about').target).toBe('[data-nav-key="/"]');
  });

  it('accepts only the current practice instance, supports cancellation and rewinds deletion', () => {
    const add = tourReducer(startTour, { type: 'go', page: 'add' });
    const adding = tourReducer(add, { type: 'pick' });
    const added = tourReducer(adding, { type: 'choose', id: 'new', board: [] });
    expect(added.page).toBe('replace');
    expect(tourReducer(added, { type: 'menu', id: 'original', x: 0, y: 0 })).toBe(added);
    expect(tourReducer(added, { type: 'remove', id: 'new' })).toBe(added);
    const menu = tourReducer(added, { type: 'menu', id: 'new', x: 10, y: 10 });
    const picking = tourReducer(menu, { type: 'pick' });
    expect(tourReducer(picking, { type: 'dismiss' })).toMatchObject({
      page: 'replace',
      picking: false,
    });
    const replaced = tourReducer(picking, { type: 'choose', id: 'replacement', board: [] });
    expect(tourReducer(replaced, { type: 'remove', id: 'new' })).toBe(replaced);
    const removed = tourReducer(replaced, { type: 'remove', id: 'replacement' });
    expect(removed.page).toBe('close');
    expect(practiceSnapshot(removed)).toBeUndefined();
    expect(practiceSnapshot(tourReducer(removed, { type: 'go', page: 'remove' }))?.id).toBe(
      'replacement',
    );
    expect(practiceSnapshot(tourReducer(replaced, { type: 'go', page: 'replace' }))?.id).toBe(
      'new',
    );
    expect(tourReducer(removed, { type: 'go', page: 'home' })).toEqual(startTour);
  });

  it('keeps a full-height list clear even in the smallest desktop window', () => {
    const { panel, frame, maxWidth } = tourLayout(
      { left: 253, top: 100, width: 510, height: 490 },
      { width: 352, height: 236 },
      { width: 780, height: 600 },
    );
    expect(panel.left).toBeGreaterThanOrEqual(14);
    expect(maxWidth).toBeGreaterThanOrEqual(204);
    expect(panel.left + maxWidth).toBeLessThan(frame.left);
  });

  it('leaves a clear path from the toolbar to a widget, including the return trip', () => {
    const screen = { width: 1160, height: 760 };
    const card = { width: 352, height: 237 };
    const add = tourLayout({ left: 1076, top: 610, width: 56, height: 56 }, card, screen);
    const tile = tourLayout({ left: 105, top: 433, width: 307, height: 141 }, card, screen, true);
    const beside = { ...card, ...add.panel };
    const above = { ...card, ...tile.panel };
    expect(above.top + above.height).toBeLessThan(tile.frame.top);
    expect(tourTravel(add.frame, beside, tile.frame, above)).toBe('vertical-first');
    expect(tourTravel(tile.frame, above, add.frame, beside)).toBe('horizontal-first');
  });

  it('keeps the prompt beside the widget if neither vertical gap fits', () => {
    const { frame, panel } = tourLayout(
      { left: 120, top: 200, width: 160, height: 240 },
      { width: 352, height: 237 },
      { width: 780, height: 600 },
      true,
    );
    expect(panel.left).toBeGreaterThan(frame.left + frame.width);
  });

  it.each([
    { left: 0, top: 0, width: 64, height: 600 },
    { left: 273, top: 92, width: 455, height: 65 },
    { left: 250, top: 495, width: 500, height: 55 },
    { left: 700, top: 230, width: 55, height: 40 },
  ])('keeps the panel in bounds and clear of the highlighted area at $left,$top', (target) => {
    const viewport = { width: 780, height: 600 };
    const card = { width: 352, height: 238 };
    const { frame, panel } = tourLayout(target, card, viewport);
    expect(panel.left).toBeGreaterThanOrEqual(0);
    expect(panel.top).toBeGreaterThanOrEqual(0);
    expect(panel.left + card.width).toBeLessThanOrEqual(viewport.width);
    expect(panel.top + card.height).toBeLessThanOrEqual(viewport.height);
    expect(
      panel.left + card.width <= frame.left ||
        panel.top + card.height <= frame.top ||
        panel.left >= frame.left + frame.width ||
        panel.top >= frame.top + frame.height,
    ).toBe(true);
  });
});
