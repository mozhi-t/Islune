import { TZDate } from '@date-fns/tz';
import { addDays, endOfDay, format, isSameDay, startOfDay } from 'date-fns';
import { RRule, rrulestr } from 'rrule';
import { text, type Row } from '../../services/core';

export const taskListPlugin = 'official.task-list';
export const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
export function asLocalInput(value: string, zone = localZone) {
  if (!value) return '';
  try {
    const date = new TZDate(value, zone);
    return Number.isNaN(+date) ? '' : format(date, "yyyy-MM-dd'T'HH:mm");
  } catch {
    return '';
  }
}
export function fromLocalInput(value: string, zone: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error('请选择完整的日期和时间');
  new Intl.DateTimeFormat('zh-CN', { timeZone: zone });
  const [, y, m, d, h, minute] = match;
  const date = new TZDate(Number(y), Number(m) - 1, Number(d), Number(h), Number(minute), zone);
  if (format(date, "yyyy-MM-dd'T'HH:mm") !== value)
    throw new Error('该时间在所选时区无效，请调整夏令时切换时间');
  return date.toISOString();
}
export function recurrenceRule(value: unknown): string {
  return typeof value === 'object' && value !== null && 'rrule' in value
    ? String((value as { rrule: unknown }).rrule)
    : '';
}
export function validateRule(rule: string) {
  if (!rule.trim()) return;
  if (rule.length > 512 || /[\r\n]/.test(rule) || /\b(BYSECOND|BYMINUTE|BYHOUR)=/i.test(rule))
    throw new Error('重复规则仅支持每天或更长的周期，不支持小时、分钟或秒级展开');
  const parsed = rrulestr(rule.startsWith('RRULE:') ? rule : `RRULE:${rule}`);
  if (
    !(parsed instanceof RRule) ||
    parsed.options.freq > RRule.DAILY ||
    parsed.options.interval < 1
  )
    throw new Error('请选择每天、每周、每月或每年的有效重复规则');
}
export function recurrence(rule: string, start: Date, zone = localZone) {
  validateRule(rule);
  new Intl.DateTimeFormat('zh-CN', { timeZone: zone });
  // rrule's TZID conversion depends on the host zone. Expand a floating UTC
  // calendar, then resolve every wall time explicitly in the event's IANA zone.
  const floating = (date: Date) => {
    const local = new TZDate(date, zone);
    return new Date(
      Date.UTC(
        local.getFullYear(),
        local.getMonth(),
        local.getDate(),
        local.getHours(),
        local.getMinutes(),
        local.getSeconds(),
      ),
    );
  };
  const actual = (date: Date) =>
    new Date(
      +new TZDate(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate(),
        date.getUTCHours(),
        date.getUTCMinutes(),
        date.getUTCSeconds(),
        zone,
      ),
    );
  const schedule = rrulestr(rule.startsWith('RRULE:') ? rule : `RRULE:${rule}`, {
    dtstart: floating(start),
  });
  return {
    all: () => schedule.all((_date, index) => index < 10000).map(actual),
    between: (after: Date, before: Date, inclusive = false) =>
      schedule
        .between(
          new Date(+floating(after) - 172800000),
          new Date(+floating(before) + 172800000),
          true,
        )
        .map(actual)
        .filter((date) =>
          inclusive ? date >= after && date <= before : date > after && date < before,
        ),
    after: (date: Date, inclusive = false) => {
      let next = schedule.after(floating(date), inclusive);
      if (next && (inclusive ? +actual(next) < +date : +actual(next) <= +date))
        next = schedule.after(next, false);
      return next ? actual(next) : null;
    },
  };
}
export interface Occurrence {
  row: Row;
  start: Date;
  end: Date;
  key: string;
}
export function occurrences(rows: Row[], start: Date, end: Date): Occurrence[] {
  const result: Occurrence[] = [];
  for (const row of rows) {
    const original = new Date(text(row, 'start_at'));
    const ending = new Date(text(row, 'end_at'));
    if (Number.isNaN(+original) || Number.isNaN(+ending)) continue;
    const duration = Math.max(0, +ending - +original);
    const rule = recurrenceRule(row.recurrence);
    let dates = [original];
    if (rule) {
      try {
        dates = recurrence(rule, original, text(row, 'timezone', localZone))
          .between(new Date(+start - duration), endOfDay(end), true)
          .slice(0, 500);
      } catch {
        dates = [original];
      }
    }
    for (const date of dates) {
      const finish = new Date(+date + duration);
      if (finish >= start && date <= endOfDay(end))
        result.push({ row, start: date, end: finish, key: `${row.id}:${date.toISOString()}` });
    }
  }
  return result.sort((a, b) => +a.start - +b.start);
}
export function inDay(event: Occurrence, day: Date) {
  return (
    event.start < addDays(startOfDay(day), 1) &&
    event.end >= startOfDay(day) &&
    !(
      isSameDay(event.end, day) &&
      event.end.getHours() === 0 &&
      event.end.getMinutes() === 0 &&
      !isSameDay(event.start, day)
    )
  );
}
