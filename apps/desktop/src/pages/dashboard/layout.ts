import { legacyWidget, canonicalId } from './legacy-widgets';
import type { PluginWidgetDefinition } from '@workspace/plugin-protocol';
import type { PluginInfo } from '../../services/core';

export const minimum = { columns: 10, rows: 6 };
export type Bounds = typeof minimum;
// Keep a two-cell widget near 148 CSS pixels even on a maximized display.
export function measure(width: number, height: number) {
  const gap = width < 850 ? 10 : 12;
  const columns = Math.max(minimum.columns, Math.round((width + gap) / 80));
  const rows = Math.max(minimum.rows, Math.round((height + gap) / 80));
  return {
    width,
    height,
    columns,
    rows,
    gap,
    stepX: (width + gap) / columns,
    stepY: (height + gap) / rows,
  };
}
export function measureBoard() {
  if (typeof document === 'undefined') return undefined;
  const content = document.querySelector<HTMLElement>('.main .content');
  if (!content) return undefined;
  const rect = content.getBoundingClientRect();
  const style = getComputedStyle(content);
  const compact = window.matchMedia('(max-width: 900px)').matches;
  const probe = document.createElement('div');
  probe.className = 'page-header';
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;margin:0;';
  probe.innerHTML = '<div><h1>主页</h1></div>';
  content.appendChild(probe);
  const header = probe.getBoundingClientRect().height + 24;
  probe.remove();
  return measure(
    rect.width - (parseFloat(style.paddingLeft) || 0) - (compact ? 84 : 92),
    rect.height - (parseFloat(style.paddingTop) || 0) - (compact ? 16 : 24) - header,
  );
}
export const system = 'system';
export interface Size {
  w: number;
  h: number;
}
export interface Widget extends Size {
  instanceId: string;
  pluginId: string;
  widgetId: string;
  settings: Record<string, unknown>;
  x: number;
  y: number;
  page?: number;
}
export type Layouts = Record<string, Widget[]>;
export type Contribution = Partial<PluginWidgetDefinition> & {
  pluginId: string;
  id: string;
  title?: string;
};
export interface Definition extends Size {
  pluginId: string;
  id: string;
  title: string;
  group: string;
  entrypoint?: string;
  minSize?: Size;
  maxSize?: Size;
  preview?: PluginWidgetDefinition['preview'];
}

function builtin(id: string, title: string, group: string, w = 2, h = 2): Definition {
  return {
    id,
    title,
    group,
    w,
    h,
    pluginId: system,
    minSize: {
      w: Math.min(w, 3),
      h: Math.min(h, ['calendar', 'remaining', 'storage-chart'].includes(id) ? 3 : 2),
    },
  };
}
export const builtins = [
  builtin('clock', '数字时钟', '时钟', 4),
  builtin('compact-clock', '极简时钟', '时钟'),
  builtin('day-clock', '昼夜时钟', '时钟', 3),
  builtin('dial', '指针时钟', '时钟'),
  builtin('calendar', '月历', '日期与进度', 3, 3),
  builtin('week', '一周日历', '日期与进度', 4),
  builtin('date', '日期牌', '日期与进度'),
  builtin('day-progress', '今日已过', '日期与进度', 3),
  builtin('year', '年度进度', '日期与进度', 3),
  builtin('year-heatmap', '年度热力图', '日期与进度', 3),
  builtin('remaining', '时间余额', '日期与进度', 3, 3),
  builtin('storage', '总使用空间', '存储分析', 3),
  builtin('database', '数据库存储', '存储分析'),
  builtin('storage-chart', '空间构成', '存储分析', 4, 3),
  builtin('sync', '同步状态', '数据同步', 3),
  builtin('sync-compact', '同步捷径', '数据同步'),
  builtin('notifications', '通知中心', '消息与隐私', 3),
  builtin('inbox-list', '最近通知', '消息与隐私', 4, 3),
  builtin('protection', '防截屏', '消息与隐私'),
  builtin('quote', '每日一句', '个性化', 4),
  builtin('theme', '界面主题', '个性化'),
  builtin('text', '自定义文本', '个性化'),
  builtin('photo', '图片', '个性化'),
];
// Older signed plugins shipped before widgets.json and have no per-view minimum.
function minimumFor(item: Contribution): Size | undefined {
  if (item.minSize || !item.pluginId.startsWith('official.')) return item.minSize;
  if (['quick-note', 'quick-fragment', 'board-preview', 'note-preview'].includes(item.id))
    return { w: 3, h: 3 };
  if (
    [
      'today-tasks',
      'seven-day-tasks',
      'upcoming-tasks',
      'recent-notes',
      'favorite-notes',
      'recent-boards',
      'favorite-boards',
      'category-expenses',
      'expiring-services',
      'upcoming-bills',
      'monthly-cost',
    ].includes(item.id)
  )
    return { w: 3, h: 2 };
  return { w: 2, h: 2 };
}
export function catalog(
  items: Contribution[],
  plugins: PluginInfo[],
  { columns, rows } = minimum,
): Definition[] {
  const definitions = [...builtins];
  for (const item of items) {
    const plugin = plugins.find((p) => p.id === item.pluginId && p.enabled);
    if (!plugin || item.pluginId === system || typeof item.id !== 'string') continue;
    const group = typeof item.group === 'string' ? item.group : '';
    const label =
      item.pluginId === 'official.fragments' && canonicalId(item.id) === 'recent-fragments'
        ? '最近碎片'
        : item.name || item.title;
    const legacy = !item.preview ? legacyWidget(item.pluginId, item.id) : undefined;
    definitions.push({
      pluginId: item.pluginId,
      id: item.id,
      title: typeof label === 'string' ? label : item.id,
      group: [plugin.name || plugin.id, group].filter(Boolean).join(' · '),
      w: clamp(legacy?.w ?? item.defaultSize?.w ?? 4, 2, columns),
      h: clamp(legacy?.h ?? item.defaultSize?.h ?? 3, 2, rows),
      minSize: minimumFor(legacy ? { ...item, id: canonicalId(item.id) } : item),
      maxSize: item.maxSize,
      preview: item.preview,
      entrypoint: item.entrypoint,
    });
  }
  // Expose the day filter for signed task packages that only declared the all-time progress view.
  const progress = definitions.find(
    (d) => d.pluginId === 'official.task-list' && canonicalId(d.id) === 'task-progress',
  );
  if (
    progress &&
    !definitions.some((d) => d.pluginId === progress.pluginId && d.id === 'today-progress')
  ) {
    definitions.splice(definitions.indexOf(progress) + 1, 0, {
      pluginId: progress.pluginId,
      group: progress.group,
      id: 'today-progress',
      title: '今日任务进度',
      w: 3,
      h: 2,
      minSize: { w: 2, h: 2 },
    });
  }
  return definitions;
}
export function definition(list: Definition[], w: Widget) {
  return list.find((d) => d.pluginId === w.pluginId && d.id === w.widgetId);
}
export function defaults(plugins: PluginInfo[], bounds = minimum): Widget[] {
  const active = (id: string) => plugins.some((p) => p.id === id && p.enabled);
  function tile(id: string, x: number, y: number, w: number, h: number, pluginId = system): Widget {
    return { instanceId: crypto.randomUUID(), widgetId: id, pluginId, x, y, w, h, settings: {} };
  }
  const wide = bounds.columns >= 12;
  return [
    tile('clock', 0, 0, 4, 2),
    tile('calendar', 4, 0, 3, wide ? 4 : 3),
    tile('year', 7, 0, 3, 2),
    active('official.task-list')
      ? tile('today-tasks', 0, 2, 4, 2, 'official.task-list')
      : tile('quote', 0, 2, 4, 2),
    ...(wide
      ? [
          tile('dial', 10, 0, 2, 2),
          active('official.fragments')
            ? tile('recent-fragments', 10, 2, 2, 2, 'official.fragments')
            : tile('protection', 10, 2, 2, 2),
        ]
      : [
          active('official.fragments')
            ? tile('recent-fragments', 4, 3, 3, 2, 'official.fragments')
            : tile('dial', 4, 3, 2, 2),
        ]),
    active('official.notes')
      ? tile('recent-notes', 7, 2, 3, 2, 'official.notes')
      : tile('sync', 7, 2, 3, 2),
  ];
}
function clamp(value: number, min: number, max: number, snap = true) {
  return Number.isFinite(value)
    ? Math.min(max, Math.max(min, snap ? Math.round(value) : value))
    : min;
}
export function sized(size: Size, d?: Definition, { columns, rows } = minimum, snap = true) {
  const minW = clamp(d?.minSize?.w ?? 2, 2, columns);
  const minH = clamp(d?.minSize?.h ?? 2, 2, rows);
  return {
    w: clamp(size.w, minW, clamp(d?.maxSize?.w ?? columns, minW, columns), snap),
    h: clamp(size.h, minH, clamp(d?.maxSize?.h ?? rows, minH, rows), snap),
  };
}
export function fits(w: Widget, others: Widget[], { columns, rows } = minimum) {
  return (
    w.x >= 0 &&
    w.y >= 0 &&
    w.x + w.w <= columns &&
    w.y + w.h <= rows &&
    !others.some(
      (o) =>
        (o.page ?? 0) === (w.page ?? 0) &&
        w.x < o.x + o.w &&
        w.x + w.w > o.x &&
        w.y < o.y + o.h &&
        w.y + w.h > o.y,
    )
  );
}
export function vacancy(tile: Widget, others: Widget[], near?: Widget, bounds = minimum) {
  const { columns, rows } = bounds;
  let best: Widget | undefined;
  let distance = Infinity;
  for (let y = 0; y <= rows - tile.h; y++)
    for (let x = 0; x <= columns - tile.w; x++) {
      const candidate = { ...tile, x, y };
      if (!fits(candidate, others, bounds)) continue;
      if (!near) return candidate;
      const score = Math.abs(x - near.x) + Math.abs(y - near.y);
      if (score < distance) {
        best = candidate;
        distance = score;
      }
    }
  return best;
}
// Keep the opposite corner anchored. Pointer and keyboard adjustments share these limits.
export function adjust(
  tile: Widget,
  dx: number,
  dy: number,
  corner: string,
  d?: Definition,
  bounds = minimum,
  snap = true,
): Widget {
  const { columns, rows } = bounds;
  if (!corner)
    return {
      ...tile,
      x: clamp(tile.x + dx, 0, columns - tile.w),
      y: clamp(tile.y + dy, 0, rows - tile.h),
    };
  const west = corner.includes('w'),
    north = corner.includes('n');
  const right = tile.x + tile.w,
    bottom = tile.y + tile.h;
  const size = sized(
    { w: tile.w + (west ? -dx : dx), h: tile.h + (north ? -dy : dy) },
    d,
    bounds,
    snap,
  );
  const w = Math.min(size.w, west ? right : columns - tile.x);
  const h = Math.min(size.h, north ? bottom : rows - tile.y);
  return { ...tile, w, h, x: west ? right - w : tile.x, y: north ? bottom - h : tile.y };
}
// Relocate only intersecting tiles. Reject the entire move if any would spill off the board.
export function place(items: Widget[], target: Widget, bounds = minimum): Widget[] | undefined {
  const still = items.filter((w) => w.instanceId !== target.instanceId);
  const occupied = [target, ...still.filter((w) => fits(w, [target], bounds))];
  const displaced = still
    .filter((w) => !fits(w, [target], bounds))
    .sort((a, b) => b.w * b.h - a.w * a.h);
  for (const item of displaced) {
    const spot = vacancy(item, occupied, item, bounds);
    if (!spot) return;
    occupied.push(spot);
  }
  return items.map((w) => occupied.find((o) => o.instanceId === w.instanceId)!);
}
export function contentRows(items: Widget[], page = 0) {
  return items.reduce((rows, w) => ((w.page ?? 0) === page ? Math.max(rows, w.y + w.h) : rows), 0);
}
export function migrate(
  layouts: Layouts,
  fallback: Widget[],
  width: number,
  bounds = minimum,
  definitions: Definition[] = builtins,
  growable = false,
) {
  const { columns } = bounds;
  const key = width >= 1200 ? 'lg' : width >= 900 ? 'md' : width >= 600 ? 'sm' : 'xs';
  const source = [layouts.board, layouts[key], layouts.lg, layouts.md, layouts.sm, layouts.xs].find(
    Array.isArray,
  );
  const items = source ?? fallback;
  const board = { ...bounds };
  const scaled = !source || Boolean(layouts.board);
  if (growable) {
    for (const item of items) {
      if (!item || typeof item.widgetId !== 'string' || typeof item.pluginId !== 'string') continue;
      const y = scaled ? item.y : Math.floor(item.y / 2);
      const h = scaled ? item.h : Math.ceil(item.h / 2);
      const bottom = (Number.isFinite(y) ? y : 0) + (Number.isFinite(h) ? h : 0);
      if (bottom > board.rows) board.rows = bottom;
    }
  }

  const result: Widget[] = [];
  for (const item of items) {
    if (!item || typeof item.widgetId !== 'string' || typeof item.pluginId !== 'string') continue;
    const size = sized(
      { ...item, h: !source || layouts.board ? item.h : Math.ceil(item.h / 2) },
      definition(definitions, item),
      board,
    );
    const page = clamp(item.page ?? 0, 0, items.length);
    const tile = {
      ...item,
      ...size,
      settings: item.settings ?? {},
      page,
      x: clamp(item.x, 0, columns - size.w),
      y: clamp(!source || layouts.board ? item.y : Math.floor(item.y / 2), 0, board.rows - size.h),
    };
    if (!tile.instanceId || result.some((w) => w.instanceId === tile.instanceId))
      tile.instanceId = crypto.randomUUID();
    while (!fits(tile, result, board)) {
      const spot = vacancy(tile, result, undefined, board);
      if (spot) {
        Object.assign(tile, spot);
        break;
      }
      if (!growable) {
        tile.page++;
        continue;
      }
      board.rows += size.h;
    }
    result.push(tile);
  }
  return result;
}
