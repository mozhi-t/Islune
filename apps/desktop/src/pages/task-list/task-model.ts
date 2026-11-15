import { type Row, jsonArray, number, text } from '../../services/core';
export interface Draft {
  id?: string;
  version?: number;
  title: string;
  description: string;
  date: string;
  time: string;
  timezone: string;
  priority: number;
  notify: boolean;
  offsets: number[];
  repeat: boolean;
  rule: string;
  category: string;
  tags: string;
  seriesId?: string;
  occurrence?: string;
  legacy?: Record<string, unknown>;
}
export type ListView = 'all' | 'today' | 'week' | 'completed' | 'trash' | `category:${string}`;
export type CalendarView = 'year' | 'month' | 'calendar-week' | 'agenda';
export type View = ListView | CalendarView | 'quadrants';
export function isCalendarView(view: View): view is CalendarView {
  return view === 'year' || view === 'month' || view === 'calendar-week' || view === 'agenda';
}
export const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export function weekdayLabel(date: string) {
  return weekdays[new Date(`${date}T12:00:00Z`).getUTCDay()];
}
export const quadrantPriorities = [1, 2, 3, 0] as const;
export type Priority = (typeof quadrantPriorities)[number];
export const priorities = ['无', '高', '中', '低'];
export const leads = [
  [0, '准时'],
  [5, '提前5分钟'],
  [15, '提前15分钟'],
  [30, '提前30分钟'],
  [60, '提前1小时'],
  [1440, '提前1天'],
] as const;
export const presets = [
  ['FREQ=DAILY', '每天'],
  ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '工作日'],
  ['FREQ=WEEKLY', '每周'],
  ['FREQ=MONTHLY', '每月'],
  ['FREQ=YEARLY', '每年'],
] as const;
export function dayInZone(zone: string, date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}
export function shiftDay(date: string, days: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function shiftMonth(month: string, amount: number) {
  const date = new Date(`${month}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + amount);
  return date.toISOString().slice(0, 7);
}
export function calendarWeek(date: string, weekStart = 0) {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return Array.from({ length: 7 }, (_, index) =>
    shiftDay(date, index - ((weekday - weekStart + 7) % 7)),
  );
}
export function monthWeeks(month: string, weekStart = 0) {
  const first = `${month}-01`;
  const last = shiftDay(`${shiftMonth(month, 1)}-01`, -1);
  const start = calendarWeek(first, weekStart)[0];
  const weeks: string[][] = [];
  for (let sunday = start; sunday <= last; sunday = shiftDay(sunday, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, weekday) => shiftDay(sunday, weekday)));
  }
  return weeks;
}
export function dateOf(r: Row) {
  if (text(r, 'due_date')) return text(r, 'due_date');
  const date = new Date(text(r, 'due_at'));
  if (!Number.isFinite(+date)) return '';
  try {
    return dayInZone(text(r, 'timezone', 'Asia/Shanghai'), date);
  } catch {
    return '';
  }
}
export function overdue(r: Row, now: number) {
  const date = dateOf(r);
  return (
    !!date &&
    (text(r, 'due_time')
      ? +new Date(text(r, 'due_at')) < now
      : date < dayInZone(text(r, 'timezone', 'Asia/Shanghai'), new Date(now)))
  );
}
export function calendarTasks(tasks: Row[], weeks: string[][]) {
  const days = new Map(weeks.flat().map((date) => [date, [] as Row[]]));
  for (const row of tasks) {
    if (!row.deleted_at) days.get(dateOf(row))?.push(row);
  }
  for (const rows of days.values()) {
    rows.sort(
      (a, b) =>
        number(a, 'completed') - number(b, 'completed') ||
        text(a, 'due_time').localeCompare(text(b, 'due_time')) ||
        text(a, 'created_at').localeCompare(text(b, 'created_at')) ||
        a.id.localeCompare(b.id),
    );
  }
  return days;
}
export function matches(r: Row, v: ListView, today: string) {
  return (
    v === 'all' ||
    (v === 'today'
      ? dateOf(r) === today
      : v === 'week'
        ? dateOf(r) >= today && dateOf(r) <= shiftDay(today, 6)
        : v.startsWith('category:')
          ? text(r, 'project_id') === v.slice(9)
          : false)
  );
}
export function newDraft(zone: string, category = ''): Draft {
  return {
    title: '',
    description: '',
    date: '',
    time: '',
    timezone: zone,
    priority: 0,
    notify: false,
    offsets: [0],
    repeat: false,
    rule: 'FREQ=DAILY',
    category,
    tags: '',
  };
}
export function draftOf(row: Row, series?: Row): Draft {
  return {
    id: row.id,
    version: number(row, 'version'),
    title: text(row, 'title'),
    description: text(row, 'description'),
    date: dateOf(row),
    time: text(row, 'due_time'),
    timezone: text(row, 'timezone', 'Asia/Shanghai'),
    priority: number(row, 'priority'),
    notify: !!number(row, 'notify_enabled'),
    offsets:
      Array.isArray(row.reminder_offsets) && row.reminder_offsets.length
        ? (row.reminder_offsets as number[])
        : [0],
    repeat: !!series && !!number(series, 'enabled'),
    rule: series
      ? String((series.recurrence as Record<string, unknown>)?.rrule || 'FREQ=DAILY')
      : 'FREQ=DAILY',
    category: text(row, 'project_id'),
    tags: jsonArray(row, 'tags').join(', '),
    seriesId: text(row, 'series_id'),
    occurrence: text(row, 'occurrence_at'),
    legacy: row.legacy_event as Record<string, unknown>,
  };
}
export function draftValues(d: Draft) {
  return {
    title: d.title.trim(),
    description: d.description,
    due_date: d.date || null,
    due_time: d.time || null,
    timezone: d.timezone,
    priority: d.priority,
    notify_enabled: +d.notify,
    reminder_offsets: d.offsets,
    project_id: d.category || null,
    tags: [
      ...new Set(
        d.tags
          .split(/[,，\s]+/)
          .map((s) => s.replace(/^#/, ''))
          .filter(Boolean),
      ),
    ],
  };
}
export function labelDate(date: string, today: string) {
  return date === today
    ? '今天'
    : date === shiftDay(today, 1)
      ? '明天'
      : new Intl.DateTimeFormat('zh-CN', {
          month: 'long',
          day: 'numeric',
          weekday: 'short',
        }).format(new Date(`${date}T12:00:00`));
}
export function groupsOf(tasks: Row[], view: ListView, today: string, now: number) {
  const visible = tasks.filter((r) =>
    view === 'trash'
      ? !!r.deleted_at
      : view === 'completed'
        ? !r.deleted_at && !!number(r, 'completed')
        : !r.deleted_at && !number(r, 'completed') && matches(r, view, today),
  );
  const groups = new Map<string, Row[]>();
  for (const r of visible) {
    const key =
      view === 'trash'
        ? '回收站'
        : view === 'completed'
          ? '已完成'
          : overdue(r, now)
            ? '0:已过期'
            : dateOf(r)
              ? `1:${dateOf(r)}`
              : '2:无日期';
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([key, rows]) =>
        [
          key,
          rows.sort((a, b) =>
            view === 'trash'
              ? text(b, 'deleted_at').localeCompare(text(a, 'deleted_at'))
              : view === 'completed'
                ? text(b, 'completed_at').localeCompare(text(a, 'completed_at'))
                : number(b, 'pinned') - number(a, 'pinned') ||
                  (number(a, 'priority') || 4) - (number(b, 'priority') || 4) ||
                  text(a, 'due_at').localeCompare(text(b, 'due_at')) ||
                  text(a, 'created_at').localeCompare(text(b, 'created_at')),
          ),
        ] as const,
    );
}
