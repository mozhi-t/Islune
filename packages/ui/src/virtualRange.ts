export function virtualRange(
  count: number,
  scroll: number,
  height: number,
  rowHeight: number,
  overscan = 5,
) {
  const start = Math.max(
    0,
    Math.min(Math.max(0, count - 1), Math.floor(scroll / rowHeight) - overscan),
  );
  const end = Math.min(count, Math.ceil((scroll + height) / rowHeight) + overscan);
  return { start, end: Math.max(start, end), totalHeight: count * rowHeight };
}
