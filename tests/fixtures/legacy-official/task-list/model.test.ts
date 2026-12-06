import { describe, expect, it } from 'vitest';
import {
  asLocalInput,
  fromLocalInput,
  inDay,
  occurrences,
  recurrence,
  validateRule,
} from '../../../../apps/desktop/src/pages/task-list/model';

describe('calendar timezone and recurrence', () => {
  it('converts a named-zone input to its actual instant', () => {
    expect(+new Date(fromLocalInput('2026-10-24T09:30', 'Asia/Shanghai'))).toBe(
      +new Date('2026-10-24T01:30:00Z'),
    );
    expect(asLocalInput('2026-10-24T01:30:00Z', 'Asia/Shanghai')).toBe('2026-10-24T09:30');
  });
  it('rejects a nonexistent daylight-saving time', () => {
    expect(() => fromLocalInput('2026-03-08T02:30', 'America/New_York')).toThrow();
  });
  it('keeps a recurring event at the same local hour across daylight-saving changes', () => {
    const rule = recurrence(
      'FREQ=WEEKLY;COUNT=3',
      new Date('2026-10-25T13:00:00Z'),
      'America/New_York',
    );
    expect(rule.all().map((date) => asLocalInput(date.toISOString(), 'America/New_York'))).toEqual([
      '2026-10-25T09:00',
      '2026-11-01T09:00',
      '2026-11-08T09:00',
    ]);
  });
  it('bounds supported rules to daily or longer periods', () => {
    expect(() => validateRule('FREQ=SECONDLY')).toThrow();
    expect(() => validateRule('FREQ=DAILY;BYSECOND=1,2,3')).toThrow();
    expect(() => validateRule('FREQ=WEEKLY;BYDAY=MO,WE,FR')).not.toThrow();
  });
  it('expands only occurrences intersecting the visible range', () => {
    const rows = [
      {
        id: 'event',
        title: 'Standup',
        start_at: '2026-10-19T01:00:00Z',
        end_at: '2026-10-19T02:00:00Z',
        timezone: 'Asia/Shanghai',
        recurrence: { rrule: 'FREQ=DAILY;COUNT=10' },
      },
    ];
    const result = occurrences(
      rows,
      new Date('2026-10-24T00:00:00Z'),
      new Date('2026-10-25T23:59:59Z'),
    );
    expect(result.every((event) => event.row.id === 'event')).toBe(true);
    expect(result.some((event) => event.start.toISOString() === '2026-10-24T01:00:00.000Z')).toBe(
      true,
    );
  });
  it('does not draw a midnight-ending event on the following day', () => {
    const start = new Date(2026, 9, 24, 9);
    const end = new Date(2026, 9, 25, 0);
    expect(inDay({ row: { id: 'event' }, start, end, key: 'event' }, new Date(2026, 9, 25))).toBe(
      false,
    );
  });
});
