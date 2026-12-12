import type { Row } from './core';

/** One bounded IPC call per page; never silently use only the first 1,000 records. */
export async function readAllRows(
  read: (offset: number, limit: number) => Promise<Row[]>,
  signal?: AbortSignal,
): Promise<Row[]> {
  const rows = new Map<string, Row>();
  const batch = 1000;
  for (let offset = 0; offset <= 100000; offset += batch) {
    signal?.throwIfAborted();
    const page = await read(offset, batch);
    signal?.throwIfAborted();
    if (offset === 100000 && page.length)
      throw new Error('记录超过当前界面的十万条读取上限，请通过搜索缩小范围');
    for (const row of page) rows.set(row.id, row);
    if (page.length < batch) return [...rows.values()];
  }
  return [...rows.values()];
}
