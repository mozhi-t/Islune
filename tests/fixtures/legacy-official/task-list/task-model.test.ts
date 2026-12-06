import { describe, expect, it } from 'vitest';
import {
  dateOf,
  draftValues,
  groupsOf,
  newDraft,
  overdue,
} from '../../../../apps/desktop/src/pages/task-list/task-model';
describe('task list dates and groups', () => {
  const now = Date.parse('2026-11-05T14:30:00Z');
  it('defaults to no date with independent notification and repeat switches', () => {
    const draft = newDraft('Asia/Shanghai');
    expect(draftValues(draft)).toMatchObject({ due_date: null, due_time: null, notify_enabled: 0 });
    expect(draft.repeat).toBe(false);
  });
  it('keeps date-only tasks active until their local day ends', () => {
    const row = { id: '1', due_date: '2026-11-05', timezone: 'Asia/Shanghai' };
    expect(overdue(row, now)).toBe(false);
    expect(overdue(row, Date.parse('2026-11-05T16:00:00Z'))).toBe(true);
    expect(dateOf(row)).toBe('2026-11-05');
  });
  it('groups overdue, dates and undated, sorting pinned tasks and priorities within groups', () => {
    const tasks = [
      { id: 'none' },
      { id: 'later', due_date: '2026-11-06' },
      { id: 'low', priority: 3, due_date: '2026-11-05' },
      { id: 'high', priority: 1, due_date: '2026-11-05' },
      { id: 'pin', pinned: 1, due_date: '2026-11-05' },
      { id: 'past', due_date: '2026-11-04' },
    ];
    const groups = groupsOf(tasks, 'all', '2026-11-05', now);
    expect(groups.map(([key]) => key)).toEqual([
      '0:已过期',
      '1:2026-11-05',
      '1:2026-11-06',
      '2:无日期',
    ]);
    expect(groups[1][1].map((r) => r.id)).toEqual(['pin', 'high', 'low']);
    expect(groupsOf(tasks, 'today', '2026-11-05', now).flatMap(([, rows]) => rows)).toHaveLength(3);
  });
});
