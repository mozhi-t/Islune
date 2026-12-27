import { describe, it, expect } from 'vitest';
import {
  adjust,
  catalog,
  builtins,
  contentRows,
  measure,
  defaults,
  fits,
  migrate,
  place,
  vacancy,
  type Widget,
} from './layout';

const tile = (x = 0, y = 0): Widget => ({
  x,
  y,
  instanceId: x + '-' + y,
  widgetId: 'dial',
  pluginId: 'system',
  settings: {},
  w: 2,
  h: 2,
});
describe('fixed home board', () => {
  it('uses only published widget names and does not synthesize undeclared views', () => {
    const plugins = ['official.notes', 'official.fragments', 'official.task-list'].map((id) => ({
      id,
      enabled: true,
      name: id,
      version: '1.0.0',
      permissions: [],
    }));
    const contributions = ['recent-notes', 'recent-fragments', 'task-progress'].map((id, i) => ({
      id,
      pluginId: plugins[i].id,
      icon: 'timer',
      name: ['最近笔记', '最近碎片', '任务进度'][i],
    }));
    const list = catalog(contributions, plugins);
    expect(list.find((d) => d.id === 'recent-notes')?.title).toBe('最近笔记');
    expect(list.find((d) => d.id === 'task-progress')?.icon).toBe('timer');
    expect(list.find((d) => d.id === 'recent-fragments')?.title).toBe('最近碎片');
    expect(list.filter((d) => d.id === 'today-progress')).toHaveLength(0);
    expect(
      catalog(
        [...contributions, { id: 'today-progress', pluginId: plugins[2].id, name: '今日任务进度' }],
        plugins,
      ).filter((d) => d.id === 'today-progress'),
    ).toHaveLength(1);
    expect(catalog(contributions, plugins.slice(0, 2)).some((d) => d.id === 'today-progress')).toBe(
      false,
    );
  });
  it('keeps small widgets compact as the available area grows', () => {
    for (const [width, height] of [
      [900, 500],
      [1270, 800],
      [1920, 1080],
      [3840, 2160],
    ]) {
      const { stepX, stepY, gap } = measure(width, height);
      for (const step of [stepX, stepY]) {
        expect(2 * step - gap).toBeLessThan(162);
        expect(2 * step - gap).toBeGreaterThan(132);
      }
    }
  });
  it('finds holes in row order and will not push a tile beyond the edge', () => {
    const board = Array.from({ length: 15 }, (_, i) => tile((i % 5) * 2, Math.floor(i / 5) * 2));
    expect(vacancy(tile(), board)).toBeUndefined();
    expect(
      vacancy(
        tile(),
        board.filter((_, i) => i !== 6),
      ),
    ).toMatchObject({ x: 2, y: 2 });
    expect(place(board, adjust(board[0], 1, 0, 'se'))).toBeUndefined();
    const swap = place(board, adjust(board[0], 2, 0, ''))!;
    expect(swap[0].x).toBe(2);
    expect(swap[1].x).toBe(0);
    expect(board[0].x).toBe(0);
  });
  it('anchors opposite corners, applies plugin constraints and clamps to all edges', () => {
    const w = tile(4, 2);
    expect(adjust(w, -10, -10, 'nw')).toMatchObject({ x: 0, y: 0, w: 6, h: 4 });
    expect(adjust(w, 10, -10, 'ne')).toMatchObject({ x: 4, y: 0, w: 6, h: 4 });
    expect(adjust(w, -10, 10, 'sw')).toMatchObject({ x: 0, y: 2, w: 6, h: 4 });
    expect(
      adjust(w, 10, 10, 'se', { id: 'a', title: 'a', group: 'a', ...w, maxSize: { w: 3, h: 3 } }),
    ).toMatchObject({ x: 4, y: 2, w: 3, h: 3 });
    expect(adjust(w, 100, 100, '')).toMatchObject({ x: 8, y: 4 });
  });
  it('applies the same minimum during fractional resizing, snapped edits and loading', () => {
    const month = builtins.find((d) => d.id === 'calendar')!;
    const initial = { ...tile(1, 1), widgetId: 'calendar', w: 4, h: 4 };
    const live = adjust(initial, 0.38, 0.6, 'nw', month, undefined, false);
    expect(live.x).toBeCloseTo(1.38);
    expect(live.w).toBeCloseTo(3.62);
    expect(adjust(initial, 8, 8, 'nw', month)).toMatchObject({ x: 2, y: 2, w: 3, h: 3 });
    expect(migrate({ board: [{ ...initial, w: 1, h: 1 }] }, [], 960)[0]).toMatchObject({
      w: 3,
      h: 3,
    });
  });
  it('migrates overflow without losing settings and respects an intentionally empty board', () => {
    const old = Array.from({ length: 23 }, (_, i) => ({
      ...tile(0, i * 5),
      w: 4,
      h: 5,
      settings: { title: String(i) },
    }));
    const migrated = migrate({ lg: old }, [], 780);
    expect(migrated.map((w) => w.settings)).toEqual(old.map((w) => w.settings));
    expect(migrated.at(-1)?.page).toBeGreaterThan(0);
    migrated.forEach((w, i) => expect(fits(w, migrated.slice(0, i))).toBe(true));
    expect(migrate({ board: migrated }, [], 1240)).toEqual(migrated);
    expect(migrate({ board: [], lg: old }, defaults([]), 900)).toEqual([]);
  });
});
describe('expandable home board', () => {
  it('keeps widgets below the viewport on the same page when rows can grow', () => {
    const tall = [
      { ...tile(0, 8), instanceId: 'low', h: 3 },
      { ...tile(0, 0), instanceId: 'top' },
    ];
    const bounds = measure(800, 480);
    const migrated = migrate({ board: tall }, [], 800, bounds, builtins, true);
    expect(migrated.map((w) => [w.instanceId, w.y, w.page])).toEqual([
      ['low', 8, 0],
      ['top', 0, 0],
    ]);
    expect(contentRows(migrated)).toBe(11);
    expect(fits(migrated[0], migrated.slice(1), { ...bounds, rows: 11 })).toBe(true);
  });
  it('computes used rows per page so trailing rows can be removed', () => {
    const board = [
      { ...tile(0, 0), page: 0 },
      { ...tile(2, 4), page: 0, h: 3 },
      { ...tile(0, 9), page: 1, h: 2 },
    ];
    expect(contentRows(board, 0)).toBe(7);
    expect(contentRows(board, 1)).toBe(11);
    expect(contentRows([], 0)).toBe(0);
  });
});
