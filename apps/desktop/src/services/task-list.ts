import { call, type Row } from './core';
import { useAppStore } from '../stores/app';

export const taskListPlugin = 'official.task-list';
export interface TaskFeed {
  tasks: Row[];
  categories: Row[];
  series: Row[];
  subtasks: Row[];
  trashRetentionDays: number;
}
export function taskRequest<T = Row>(operation: string, payload: Record<string, unknown> = {}) {
  return call<T>('service_request', {
    pluginId: taskListPlugin,
    operation: `taskList.${operation}`,
    payload,
  });
}
interface UndoAction {
  row: Row;
  kind: 'complete' | 'delete';
  version: number;
  toastId: string;
  done: boolean;
  busy: boolean;
}
const actions: UndoAction[] = [];
export async function undoTask(action?: UndoAction) {
  const target = action ?? [...actions].reverse().find((a) => !a.done && !a.busy);
  if (!target || target.done || target.busy) return;
  target.busy = true;
  try {
    await taskRequest('undo', {
      id: target.row.id,
      kind: target.kind,
      expectedVersion: target.version,
      previous: {
        completed: target.row.completed ?? 0,
        completed_at: target.row.completed_at ?? null,
      },
    });
    target.done = true;
    useAppStore
      .getState()
      .updateToast(target.toastId, {
        action: { label: '已撤回', disabled: true, onPress: () => {} },
      });
    window.dispatchEvent(new Event('task-list-changed'));
  } catch (e) {
    useAppStore.getState().notify((e as Error).message, 'error');
  } finally {
    target.busy = false;
  }
}
export async function performTaskAction(row: Row, kind: 'complete' | 'delete') {
  const result = await taskRequest(kind === 'complete' ? 'complete' : 'trash', {
    id: row.id,
    expectedVersion: row.version,
    completed: true,
  });
  const action: UndoAction = {
    row,
    kind,
    version: Number(result.version),
    toastId: '',
    done: false,
    busy: false,
  };
  action.toastId = useAppStore
    .getState()
    .notify(kind === 'complete' ? '任务已完成' : '任务已删除', 'success', {
      duration: 8000,
      action: { label: '撤回', onPress: () => void undoTask(action) },
    });
  actions.push(action);
  if (actions.length > 50) actions.shift();
  return result;
}
