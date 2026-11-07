import { confirmDialog } from '@islune/ui';
import type { QueryClient } from '@tanstack/react-query';
import { flushAll } from '../../services/autosave';
import { db, number } from '../../services/core';
import { useAppStore } from '../../stores/app';

export type NoteTrashOperation = 'delete' | 'restore' | 'purge';

export async function changeNoteTrash(
  client: QueryClient,
  id: string,
  operation: NoteTrashOperation,
) {
  const { notify, updateToast } = useAppStore.getState();
  const refresh = () => client.invalidateQueries({ queryKey: ['records', 'official.notes'] });
  if (
    operation === 'purge' &&
    !(await confirmDialog({
      title: '永久删除这篇笔记？',
      description: '此操作无法撤销。',
      confirmLabel: '永久删除',
      variant: 'danger',
    }))
  )
    return;
  if (operation === 'delete') await flushAll();
  const row = await db.changeNoteTrash(id, operation);
  if (operation === 'delete') {
    let undoing = false;
    async function undo() {
      if (undoing) return;
      undoing = true;
      try {
        await db.changeNoteTrash(id, 'restore', number(row, 'version'));
        updateToast(toastId, {
          action: { label: '已撤回', disabled: true, onPress: () => {} },
        });
        await refresh();
      } catch (error) {
        undoing = false;
        notify((error as Error).message, 'error');
      }
    }
    const toastId = notify('笔记已移入回收站', 'success', {
      duration: 8000,
      action: { label: '撤回', onPress: () => void undo() },
    });
  } else {
    notify(operation === 'restore' ? '笔记已恢复' : '笔记已永久删除');
  }
  await refresh();
}
