import { afterEach, expect, it } from 'vitest';
import { confirmDialog, dialogRequests } from './dialog-requests';

afterEach(() => dialogRequests.cancelAll());

it('serializes concurrent confirmations and ignores a stale double activation', async () => {
  const first = confirmDialog({ title: '删除笔记？', description: '确认第一项' });
  const firstId = dialogRequests.current()!.id;
  const second = confirmDialog({ title: '恢复备份？', description: '确认第二项' });
  expect(dialogRequests.current()!.title).toBe('删除笔记？');
  dialogRequests.settle(firstId, false);
  const secondId = dialogRequests.current()!.id;
  dialogRequests.settle(firstId, true);
  expect(dialogRequests.current()!.id).toBe(secondId);
  dialogRequests.settle(secondId, true);
  await expect(Promise.all([first, second])).resolves.toEqual([false, true]);
  expect(dialogRequests.current()).toBeNull();
});

it('cancels every pending operation when the host is disposed', async () => {
  const operations = [
    confirmDialog({ title: '替换内容？', description: '第一项' }),
    confirmDialog({ title: '永久删除？', description: '第二项' }),
  ];
  dialogRequests.cancelAll();
  await expect(Promise.all(operations)).resolves.toEqual([false, false]);
  expect(dialogRequests.current()).toBeNull();
});
