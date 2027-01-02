import {
  adjust,
  builtins,
  contentRows,
  place,
  vacancy,
  definition,
  sized,
  fits,
  system,
  type Definition,
  type Widget,
  type Layouts,
} from '../../desktop/src/pages/dashboard/layout';
import { localId } from './api';

export type Orientation = 'portrait' | 'landscape';
export const gridVersion = 2;
export const columns = (orientation: Orientation) => (orientation === 'portrait' ? 4 : 8);
// A widget can span the grid and at most four rows. The board itself scrolls
// and has no row cap. Plugin definitions may specify a smaller maximum.
export const limits = (orientation: Orientation) => ({ columns: columns(orientation), rows: 4 });
const orientations = ['portrait', 'landscape'] as const;

function valid(input: unknown): input is Widget {
  if (!input || typeof input !== 'object') return false;
  const item = input as Partial<Widget>;
  return (
    [item.instanceId, item.widgetId, item.pluginId].every(
      (s) => typeof s === 'string' && s.length > 0,
    ) &&
    [item.x, item.y, item.w, item.h].every(Number.isFinite) &&
    Math.abs(item.y!) <= 10000
  );
}

export function insert(
  list: Widget[],
  widget: Widget,
  orientation: Orientation,
  preferred = false,
) {
  const cols = columns(orientation);
  const bounds = {
    columns: cols,
    rows: Math.max(0, ...list.map((item) => item.y + item.h)) + widget.h,
  };
  if (
    preferred &&
    fits(widget, list, { ...bounds, rows: Math.max(bounds.rows, widget.y + widget.h) })
  )
    return [...list, widget];
  for (let y = 0; y <= bounds.rows - widget.h; y++) {
    for (let x = 0; x <= cols - widget.w; x++) {
      const next = { ...widget, x, y };
      if (fits(next, list, bounds)) return [...list, next];
    }
  }
  return list;
}

export function readLayouts(raw: unknown, definitions: Definition[] = builtins): Layouts {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const result: Layouts = {};
  for (const key of orientations) {
    const items = source[key];
    if (!Array.isArray(items)) continue;
    const legacy = source.gridVersion !== gridVersion;
    let list: Widget[] = [];
    const used = new Set<string>();
    for (const item of items.filter(valid)) {
      const instanceId = used.has(item.instanceId) ? localId() : item.instanceId;
      used.add(instanceId);
      const options =
        typeof item.settings === 'object' && item.settings && !Array.isArray(item.settings)
          ? item.settings
          : {};
      const size = sized(
        { w: item.w * (legacy ? 2 : 1), h: item.h },
        definition(definitions, item),
        limits(key),
      );
      list = insert(
        list,
        {
          ...item,
          ...size,
          instanceId,
          // Mobile uses one scrolling board. Normalize legacy page numbers
          // without adding a field to a saved layout in the other orientation.
          ...(item.page === undefined ? {} : { page: 0 }),
          settings: options,
          x: Math.round(item.x * (legacy ? 2 : 1)),
          y: Math.round(item.y),
        },
        key,
        true,
      );
    }
    // Older cascading layouts can leave screens of empty rows between cards.
    // Repair those discontinuities without reordering cards or closing small gaps.
    let end = 0;
    let offset = 0;
    for (const item of [...list].sort((a, b) => a.y - b.y)) {
      const gap = item.y - offset - end;
      if (gap >= 4) offset += gap;
      item.y -= offset;
      end = Math.max(end, item.y + item.h);
    }
    result[key] = list;
  }
  return result;
}

export function initialLayout(key: Orientation, definitions: Definition[]) {
  let list: Widget[] = [];
  const bounds = limits(key);
  // As on desktop, only fill the quote slot with a widget of the same size.
  // A different plugin order must not push the following cards down the page.
  const slot = builtins.find((item) => item.id === 'quote')!;
  const plugin = definitions.find((item) => {
    if (item.pluginId === system || item.w !== slot.w || item.h !== slot.h) return false;
    const size = sized(item, item, bounds);
    return size.w === slot.w && size.h === slot.h;
  });
  for (const id of [
    'clock',
    'date',
    'theme',
    'quote',
    'year',
    'sync-compact',
    'database',
    'inbox-list',
  ]) {
    const choice = (id === 'quote' && plugin) || builtins.find((item) => item.id === id)!;
    const widget = {
      instanceId: localId(),
      widgetId: choice.id,
      pluginId: choice.pluginId,
      settings: {},
      ...sized(choice.w === 3 ? { ...choice, w: 4 } : choice, choice, bounds),
      x: 0,
      y: 0,
    };
    list = insert(list, widget, key);
  }
  return list;
}

// Missing orientation follows the arranged layout until the user edits it.
// An explicitly empty orientation must stay empty.
export function layoutFor(layouts: Layouts, key: Orientation, definitions: Definition[]) {
  if (layouts[key]) return layouts[key];
  const other = layouts[key === 'portrait' ? 'landscape' : 'portrait'];
  if (!other) return initialLayout(key, definitions);
  return [...other]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .reduce<Widget[]>((list, item) => {
      const size = sized(item, definition(definitions, item), limits(key));
      return insert(list, { ...item, ...size }, key);
    }, []);
}

// A half-width card can trade rows with a full-width card if its neighbour
// moves with it. Repack only the two affected bands, never the rows below.
function exchange(
  items: Widget[],
  source: Widget,
  target: Widget,
  bounds: { columns: number; rows: number },
) {
  const direct = place(items, target, bounds);
  if (direct) return direct;
  const displaced: Widget[] = [];
  const occupied: Widget[] = [target];
  for (const item of items) {
    if (item.instanceId === source.instanceId) continue;
    const affected = [source, target].some(
      (row) => item.y < row.y + row.h && item.y + item.h > row.y,
    );
    (affected ? displaced : occupied).push(item);
  }
  for (const item of displaced.sort((a, b) => b.w * b.h - a.w * a.h)) {
    const spot = vacancy(item, occupied, item, bounds);
    if (!spot) return;
    occupied.push(spot);
  }
  const byId = new Map(occupied.map((item) => [item.instanceId, item]));
  return items.map((item) => byId.get(item.instanceId)!);
}

// Keep cards in their columns when a row grows. A gap absorbs the change;
// when shrinking, pull up only cards that were touching the row above.
function resizeHeight(items: Widget[], target: Widget, cols: number) {
  const before = Array<number>(cols).fill(0);
  const after = Array<number>(cols).fill(0);
  const next = [...items];
  const order = items.map((_, i) => i).sort((a, b) => items[a].y - items[b].y);
  for (const i of order) {
    const item = items[i];
    const end = item.x + item.w;
    if (item.instanceId === target.instanceId) next[i] = target;
    else {
      const oldTop = Math.max(...before.slice(item.x, end));
      const newTop = Math.max(...after.slice(item.x, end));
      const y = item.y === oldTop ? newTop : Math.max(item.y, newTop);
      if (y !== item.y) next[i] = { ...item, y };
    }
    before.fill(item.y + item.h, item.x, end);
    after.fill(next[i].y + next[i].h, item.x, end);
  }
  return next;
}

// A move is always computed from the start of the gesture. Growing the
// board on every pointermove used to push whole rows out of view.
export function positionWidget(
  items: Widget[],
  source: Widget,
  orientation: Orientation,
  spec: Definition | undefined,
  dx: number,
  dy: number,
  resize: boolean,
) {
  const cols = columns(orientation);
  const bounds = { columns: cols, rows: contentRows(items) };
  // Size is local to the top-left corner. Passing y + maxHeight as the
  // height limit would let a card grow farther on every row down the page.
  const target = resize
    ? {
        ...source,
        ...sized({ w: source.w + dx, h: source.h + dy }, spec, {
          columns: cols - source.x,
          rows: limits(orientation).rows,
        }),
      }
    : adjust(source, dx, dy, '', spec, bounds);
  if (
    target.x === source.x &&
    target.y === source.y &&
    target.w === source.w &&
    target.h === source.h
  )
    return items;

  if (resize && source.h !== target.h) {
    // Handle height first, before looking for room for any extra width.
    source = { ...source, h: target.h };
    items = resizeHeight(items, source, cols);
    if (source.w === target.w) return items;
    bounds.rows = contentRows(items);
  }

  const result = fits(target, [], bounds) && exchange(items, source, target, bounds);
  if (result) return result;
  if (!resize && dy) {
    // A one-cell drag into a packed two-cell row snaps to the next valid edge.
    const adjacent = { ...target, y: target.y + Math.sign(dy) };
    if (fits(adjacent, [], bounds)) return exchange(items, source, adjacent, bounds) ?? items;
  }
  if (resize) {
    // A wider card can genuinely need more space. Only relocate
    // the cards it now intersects, using the smallest possible extension.
    const end = bounds.rows;
    const extra = items.reduce(
      (sum, item) =>
        item.instanceId !== source.instanceId && !fits(item, [target], bounds) ? sum + item.h : sum,
      0,
    );
    for (let height = end; height <= end + extra; height++) {
      const grown = place(items, target, { columns: cols, rows: height });
      if (grown) return grown;
    }
  }
  return items;
}
