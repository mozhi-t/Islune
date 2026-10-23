import { expect, it } from 'vitest';
import { virtualRange } from './virtualRange';
it('renders a bounded window with overscan even for a hundred thousand notes', () => {
  const range = virtualRange(100000, 500000, 600, 100);
  expect(range).toEqual({ start: 4995, end: 5011, totalHeight: 10000000 });
  expect(range.end - range.start).toBeLessThan(20);
});
it('keeps empty and end-of-list windows inside the data bounds', () => {
  expect(virtualRange(0, 0, 600, 100)).toEqual({ start: 0, end: 0, totalHeight: 0 });
  const range = virtualRange(8, 700, 600, 100);
  expect(range.end).toBe(8);
  expect(range.start).toBe(2);
});
