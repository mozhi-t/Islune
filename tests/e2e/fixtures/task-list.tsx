import { createRoot } from 'react-dom/client';
import { MemoryRouter } from '../../../apps/desktop/node_modules/react-router/dist/development/index.mjs';
import {
  QueryClient,
  QueryClientProvider,
} from '../../../apps/desktop/node_modules/@tanstack/react-query/build/modern/index.js';
import { PluginUIProvider, Toast } from '@workspace/plugin-sdk/ui';
import '@workspace/plugin-sdk/ui/styles.css';
import TaskList from '../../../apps/desktop/src/pages/task-list/TaskList';
import { useAppStore } from '../../../apps/desktop/src/stores/app';
import type { Row } from '../../../apps/desktop/src/services/core';
import { dayInZone, shiftDay } from '../../../apps/desktop/src/pages/task-list/task-model';

const today = dayInZone('Asia/Shanghai');
const base = {
  event_id: null,
  completed: 0,
  notify_enabled: 0,
  deleted_at: null,
  due_time: null,
  timezone: 'Asia/Shanghai',
  version: 1,
  created_at: new Date().toISOString(),
};
const tasks: Row[] = [
  {
    ...base,
    id: 'past',
    title: '整理上周的项目资料',
    priority: 1,
    due_date: shiftDay(today, -1),
    project_id: 'work',
    tags: ['项目'],
  },
  {
    ...base,
    id: 'today',
    title: '完成任务清单的交互设计',
    priority: 2,
    due_date: today,
    project_id: 'work',
    tags: ['设计', '本周'],
  },
  {
    ...base,
    id: 'tomorrow',
    title: '准备明天的读书笔记',
    priority: 3,
    due_date: shiftDay(today, 1),
    project_id: 'personal',
    tags: [],
  },
  {
    ...base,
    id: 'none',
    title: '找一个周末，去看看新的展览',
    priority: 0,
    due_date: null,
    project_id: 'personal',
    tags: [],
  },
];
const categories: Row[] = [
  { id: 'work', name: '工作任务', color: '#086ad8' },
  { id: 'personal', name: '个人备忘', color: '#a56300' },
];
const series: Row[] = [],
  subtasks: Row[] = [];
Object.assign(window, {
  isTauri: true,
  taskFixture: { tasks, categories, series },
  __TAURI_INTERNALS__: {
    invoke: async (command: string, args: Record<string, any>) => {
      if (command === 'setting_get') return JSON.parse(localStorage.getItem(args.key) ?? 'null');
      if (command === 'setting_set') {
        localStorage.setItem(args.key, JSON.stringify(args.value));
        return null;
      }
      const { operation: op, payload: p } = args;
      if (command === 'service_request') {
        if (op === 'taskList.list')
          return structuredClone({ tasks, categories, series, subtasks, trashRetentionDays: 30 });
        if (op === 'taskList.stopSeries') {
          series.find((s) => s.id === p.id)!.enabled = 0;
          return { stopped: true };
        }
        let row = tasks.find((r) => r.id === p.id);
        if (p.expectedVersion && row?.version !== p.expectedVersion)
          throw { message: '任务已在其他位置修改', code: 'VERSION_CONFLICT' };
        if (op === 'taskList.save') {
          const fixture = (window as any).taskFixture;
          if (fixture.nextSaveError) {
            const error = fixture.nextSaveError;
            delete fixture.nextSaveError;
            throw error;
          }
          fixture.lastSave = structuredClone(p);
          if (!row) {
            row = { ...base, id: crypto.randomUUID() };
            tasks.push(row);
          }
          Object.assign(row, p.values, { version: Number(row.version) + 1 });
          if (row.due_date) row.due_at = `${row.due_date}T${row.due_time || '23:59'}:00+08:00`;
        } else if (op === 'taskList.complete')
          Object.assign(row!, {
            completed: +p.completed,
            completed_at: p.completed ? new Date().toISOString() : null,
            version: Number(row!.version) + 1,
          });
        else if (op === 'taskList.trash')
          Object.assign(row!, {
            deleted_at: new Date().toISOString(),
            version: Number(row!.version) + 1,
          });
        else if (op === 'taskList.restore')
          Object.assign(row!, { deleted_at: null, version: Number(row!.version) + 1 });
        else if (op === 'taskList.undo')
          Object.assign(row!, p.kind === 'delete' ? { deleted_at: null } : p.previous, {
            version: Number(row!.version) + 1,
          });
        else if (op === 'taskList.deleteCategory') {
          categories.splice(
            categories.findIndex((c) => c.id === p.id),
            1,
          );
          tasks.forEach((r) => {
            if (r.project_id === p.id) r.project_id = null;
          });
          return {};
        } else throw new Error(op);
        return structuredClone(row);
      }
      if (command === 'database_request') {
        const rows = p.table === 'categories' ? categories : subtasks;
        if (op === 'insert') {
          const row = { id: crypto.randomUUID(), ...p.values };
          rows.push(row);
          return row;
        }
        const row = rows.find((r) => r.id === p.where.id)!;
        if (op === 'update') Object.assign(row, p.values);
        else rows.splice(rows.indexOf(row), 1);
        return row;
      }
      throw new Error(command);
    },
  },
});
function Fixture() {
  const store = useAppStore();
  return (
    <>
      <main className="content" style={{ height: '100vh', boxSizing: 'border-box' }}>
        <TaskList />
      </main>
      {store.toasts.map((t) => (
        <Toast
          key={t.id}
          kind={t.kind}
          duration={t.duration}
          action={t.action}
          onClose={() => store.dismissToast(t.id)}
        >
          {t.message}
        </Toast>
      ))}
    </>
  );
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>
      <PluginUIProvider>
        <Fixture />
      </PluginUIProvider>
    </MemoryRouter>
  </QueryClientProvider>,
);
