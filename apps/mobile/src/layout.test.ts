import { describe, it, expect } from 'vitest';
import {
  builtins,
  contentRows,
  fits,
  system,
  type Widget,
} from '../../desktop/src/pages/dashboard/layout';
import {
  columns,
  gridVersion,
  initialLayout,
  insert,
  layoutFor,
  positionWidget,
  readLayouts,
  type Orientation,
} from './layout';

const tile = (instanceId: string, changes: Partial<Widget> = {}): Widget => ({
  instanceId,
  pluginId: system,
  widgetId: 'date',
  x: 0,
  y: 0,
  w: 2,
  h: 2,
  settings: {},
  ...changes,
});

function packed(items: Widget[], key: Orientation) {
  const rows = Math.max(...items.map((item) => item.y + item.h));
  expect(new Set(items.map((item) => item.instanceId)).size).toBe(items.length);
  items.forEach((item, index) => {
    expect(fits(item, items.slice(0, index), { columns: columns(key), rows })).toBe(true);
  });
}
describe('Android home layouts', () => {
  it('migrates old two/four column values only once without changing the original layout', () => {
    const a = tile('a', { w: 1, settings: { title: '一' } });
    const b = tile('b', { w: 1, x: 1 });
    const source = {
      board: [tile('desktop')],
      portrait: [a, b],
      landscape: [tile('wide', { x: 2, w: 2, y: 3 })],
    };
    const result = readLayouts(source);
    expect(result.board).toBeUndefined();
    expect(result.portrait).toMatchObject([
      { x: 0, w: 2, settings: { title: '一' } },
      { x: 2, w: 2 },
    ]);
    expect(result.landscape[0]).toMatchObject({ x: 4, w: 4, y: 3 });
    expect(source.portrait[1]).toEqual(b);
    expect(b.x).toBe(1);
    expect(readLayouts({ ...result, gridVersion })).toEqual(result);
  });
  it('derives only a missing orientation and never recreates explicitly removed widgets', () => {
    const wide = [
      tile('photo', { w: 7, h: 3, widgetId: 'photo', settings: { images: [{ id: 'a' }] } }),
      tile('note', { y: 3 }),
    ];
    const layouts = { landscape: wide };
    const portrait = layoutFor(layouts, 'portrait', builtins);
    packed(portrait, 'portrait');
    expect(portrait[0]).toMatchObject({ w: 4, instanceId: 'photo', settings: wide[0].settings });
    expect(wide[0].w).toBe(7);
    expect(layoutFor({ ...layouts, portrait: [] }, 'portrait', builtins)).toEqual([]);
    expect(layoutFor({ portrait: [] }, 'landscape', builtins)).toEqual([]);
    expect(layoutFor({ ...layouts, portrait }, 'landscape', builtins)).toBe(wide);
  });
  it('retains unavailable plugins, repairs collisions and skips malformed entries', () => {
    const plugin = tile('a', {
      widgetId: 'sample',
      pluginId: 'org.test.library',
      settings: { rows: 4 },
    });
    const result = readLayouts({
      gridVersion,
      portrait: [null, [], plugin, plugin, { x: 3 }, tile('b', { x: -8, w: 99, h: 0 })],
    });
    expect(result.portrait).toHaveLength(3);
    expect(result.portrait[0]).toMatchObject(plugin);
    packed(result.portrait, 'portrait');
  });
  it('fills the first free slot and allows vertical scrolling beyond 12 rows', () => {
    let grid: Widget[] = [];
    for (let i = 0; i < 19; i++) grid = insert(grid, tile(String(i)), 'portrait');
    expect(grid[18].y).toBe(18);
    grid = insert(
      grid.filter((item) => item.instanceId !== '1'),
      tile('new'),
      'portrait',
    );
    expect(grid.at(-1)).toMatchObject({ x: 2, y: 0 });
    packed(grid, 'portrait');
  });
  it.each(['portrait', 'landscape'] as const)('creates complete defaults for %s', (key) => {
    const result = initialLayout(key, builtins);
    packed(result, key);
    expect(result.find((item) => item.widgetId === 'year')?.w).toBe(4);
    expect(result.map((item) => item.widgetId)).toContain('inbox-list');
    expect(result.every((item) => item.pluginId === system)).toBe(true);
  });
  it.each(['portrait', 'landscape'] as const)(
    'matches the default plugin slot by size without shifting the other %s cards',
    (key) => {
      const quote = builtins.find((item) => item.id === 'quote')!;
      const tall = { ...quote, pluginId: 'example.notes', id: 'notes', h: 3 };
      const small = { ...quote, pluginId: 'example.stats', id: 'total', w: 2 };
      const constrained = { ...tall, h: 2, minSize: { w: 4, h: 3 } };
      const matching = { ...quote, pluginId: 'example.tasks', id: 'today' };
      const defaults = initialLayout(key, builtins);
      const positions = (items: Widget[]) => items.map(({ x, y, w, h }) => ({ x, y, w, h }));
      const definitions = [...builtins, tall, small, constrained];
      const fallback = initialLayout(key, definitions);
      expect(fallback.every((item) => item.pluginId === system)).toBe(true);
      expect(positions(fallback)).toEqual(positions(defaults));
      const withPlugin = initialLayout(key, [...definitions, matching]);
      expect(positions(withPlugin)).toEqual(positions(defaults));
      const slot = defaults.findIndex((item) => item.widgetId === 'quote');
      expect(withPlugin[slot]).toMatchObject({
        pluginId: matching.pluginId,
        widgetId: matching.id,
      });
      expect(layoutFor({ [key]: fallback }, key, [...definitions, matching])).toBe(fallback);
    },
  );
});

describe('touch editing', () => {
  it.each(['portrait', 'landscape'] as const)(
    'limits the size of a %s tile independently of its row and the total scroll area',
    (key) => {
      const cols = columns(key);
      const late = tile('late', { x: 1, y: 18 });
      const larger = positionWidget([late], late, key, undefined, 200, 200, true);
      expect(larger[0]).toMatchObject({ x: 1, y: 18, w: cols - 1, h: 4 });
      expect(positionWidget(larger, larger[0], key, undefined, 1, 1, true)).toBe(larger);
      const top = tile('top');
      const below = tile('below', { y: 2 });
      const grown = positionWidget([top, below], top, key, undefined, 0, 500, true);
      expect(grown[0].h).toBe(4);
      expect(grown[1].y).toBe(4);
      packed(grown, key);
    },
  );
  it('honors a smaller plugin maximum during resize, restore and rotation', () => {
    const spec = {
      ...builtins.find((item) => item.id === 'date')!,
      pluginId: 'org.example.stats',
      maxSize: { w: 3, h: 2 },
    };
    const item = tile('stats', { pluginId: spec.pluginId, settings: { title: '统计' } });
    const grown = positionWidget([item], item, 'portrait', spec, 10, 10, true);
    expect(grown[0]).toMatchObject({ w: 3, h: 2 });
    const raw = { gridVersion, portrait: [{ ...item, w: 4, h: 12 }, tile('bottom', { y: 12 })] };
    const saved = readLayouts(raw, [...builtins, spec]);
    expect(saved.portrait[0]).toStrictEqual(grown[0]);
    expect(saved.portrait[1].y).toBe(2);
    expect(layoutFor({ portrait: raw.portrait }, 'landscape', [spec])[0]).toMatchObject({
      w: 3,
      h: 2,
    });
    expect(raw.portrait[0].h).toBe(12);
    const unavailable = readLayouts(raw);
    expect(unavailable.portrait[0]).toMatchObject({ w: 4, h: 4, settings: { title: '统计' } });
    expect(readLayouts({ ...saved, gridVersion }, [...builtins, spec])).toEqual(saved);
  });
  it('exchanges a small and full-width row without touching later rows', () => {
    const items = initialLayout('portrait', builtins);
    const date = items[1];
    const moved = positionWidget(items, date, 'portrait', undefined, 0, -2, false);
    packed(moved, 'portrait');
    expect(moved[1].y).toBe(0);
    expect(moved[2]).toMatchObject({ y: 0, x: 2 });
    expect(moved[0].y).toBe(2);
    expect(moved.slice(3)).toEqual(items.slice(3));
    expect(items[1].y).toBe(2);
  });
  it.each(['portrait', 'landscape'] as const)('never grows a %s board on repeated moves', (key) => {
    let items = initialLayout(key, builtins);
    const order = items.map((item) => item.instanceId);
    for (let i = 1; i <= 65; i++) {
      const next = positionWidget(
        items,
        items[i % items.length],
        key,
        undefined,
        (i % 7) - 3,
        (i % 13) - 6,
        false,
      );
      expect(next.map((item) => item.instanceId)).toEqual(order);
      expect(contentRows(next)).toBeLessThanOrEqual(contentRows(items));
      packed(next, key);
      items = next;
    }
  });
  it('keeps the next row below a taller clock and restores the row when shrinking', () => {
    const items = initialLayout('portrait', builtins);
    const grown = positionWidget(items, items[0], 'portrait', undefined, 0, 1, true);
    expect(grown[0].h).toBe(items[0].h + 1);
    expect(grown.slice(1)).toEqual(items.slice(1).map((item) => ({ ...item, y: item.y + 1 })));
    expect(contentRows(grown)).toBe(contentRows(items) + 1);
    packed(grown, 'portrait');
    expect(positionWidget(grown, grown[0], 'portrait', undefined, 0, -1, true)).toEqual(items);
  });
  it('stops vertical changes at a gap, even with cards stored out of order', () => {
    const items = [
      tile('fixed', { y: 6, w: 4 }),
      tile('right', { x: 2, h: 5 }),
      tile('lower', { y: 2 }),
      tile('upper'),
    ];
    const grown = positionWidget(items, items[3], 'portrait', undefined, 0, 1, true);
    expect(grown[2]).toMatchObject({ x: 0, y: 3 });
    expect(grown[1]).toBe(items[1]);
    expect(grown[0]).toBe(items[0]);
    packed(grown, 'portrait');
    expect(positionWidget(grown, grown[3], 'portrait', undefined, 0, -1, true)).toEqual(items);
  });
  it('grows just enough for a resize and retains settings and identifiers', () => {
    const items = [
      tile('first'),
      tile('second', { x: 2, settings: { title: 'two' } }),
      tile('fixed', { y: 2, w: 4 }),
    ];
    const resized = positionWidget(items, items[0], 'portrait', undefined, 2, 0, true);
    expect(resized[0].w).toBe(4);
    expect(resized[1]).toMatchObject({ instanceId: 'second', settings: { title: 'two' }, y: 4 });
    expect(resized[2]).toEqual(items[2]);
    packed(resized, 'portrait');
    expect(positionWidget(resized, resized[0], 'portrait', undefined, 1, 0, true)).toBe(resized);
  });
  it('repairs a stray offscreen group once, even if storage order differs', () => {
    const portrait = [tile('late', { y: 400 }), tile('first'), tile('lateRight', { x: 2, y: 400 })];
    const repaired = readLayouts({ gridVersion, portrait });
    expect(repaired.portrait.map((item) => item.y)).toEqual([2, 0, 2]);
    expect(readLayouts({ ...repaired, gridVersion })).toEqual(repaired);
    expect(portrait[0].y).toBe(400);
  });
});
