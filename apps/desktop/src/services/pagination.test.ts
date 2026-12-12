import { expect, it } from 'vitest';
import { readAllRows } from './pagination';

it('includes records beyond the first page and deduplicates changes across pages', async () => {
  const data = Array.from({ length: 2401 }, (_, index) => ({ id: String(index) }));
  const offsets: number[] = [];
  const rows = await readAllRows(async (offset, limit) => {
    offsets.push(offset);
    return offset === 1000
      ? [data[999], ...data.slice(offset + 1, offset + limit)]
      : data.slice(offset, offset + limit);
  });
  expect(offsets).toEqual([0, 1000, 2000]);
  expect(rows.at(-1)?.id).toBe('2400');
  expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
});
it('stops between native calls after cancellation', async () => {
  const abort = new AbortController();
  let calls = 0;
  await expect(
    readAllRows(async () => {
      calls++;
      abort.abort();
      return [{ id: 'a' }];
    }, abort.signal),
  ).rejects.toThrow();
  expect(calls).toBe(1);
});
