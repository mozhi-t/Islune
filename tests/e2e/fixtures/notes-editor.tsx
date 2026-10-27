import { createRoot } from 'react-dom/client';
import { MemoryRouter } from '../../../apps/desktop/node_modules/react-router/dist/development/index.mjs';
import {
  QueryClient,
  QueryClientProvider,
} from '../../../apps/desktop/node_modules/@tanstack/react-query/build/modern/index.js';
import { PluginUIProvider } from '@workspace/plugin-sdk/ui';
import '@workspace/plugin-sdk/ui/styles.css';
import NotesWorkspace from '../../../apps/desktop/src/pages/notes/NotesWorkspace';
import { db, settings, type Row } from '../../../apps/desktop/src/services/core';
import { useAppStore } from '../../../apps/desktop/src/stores/app';
useAppStore.setState({ notify: (message) => console.error('Note fixture notification:', message) });

const block = (id: string, text: string) => ({
  id,
  revision: 1,
  type: 'paragraph',
  attrs: {},
  inlines: [{ text, marks: [] }],
  children: [],
});
const documents: Row[] = [
  {
    id: 'sample',
    title: '段落编辑验证',
    folder_id: 'nested',
    tags: [],
    locked: 0,
    version: 1,
    content: {
      format: 'islune.note',
      blocks: [block('first', '第一段可以独立设置格式'), block('second', '第二段保留自己的修订号')],
    },
    plain_text: '第一段可以独立设置格式\n第二段保留自己的修订号',
  },
];
const folders: Row[] = [
  { id: 'archive', name: '归档', parent_id: null },
  { id: 'root', name: '工作记录', parent_id: null },
  { id: 'nested', name: '界面设计', parent_id: 'root' },
];
const store = new Map<string, unknown>([
  ['ui.notes.sidebar', { expanded: ['root', 'nested', '__ungrouped'], ratio: 65 }],
]);
settings.get = async <T,>(key: string) => (store.get(key) ?? null) as T | null;
settings.set = async (key, value) => {
  store.set(key, structuredClone(value));
};
db.select = async (_plugin, table, options = {}) => {
  const values = table === 'documents' ? documents : table === 'folders' ? folders : [];
  const where = options.where as Record<string, unknown> | undefined;
  return structuredClone(
    values
      .filter(
        (row) =>
          (!row.deleted_at || options.includeDeleted) &&
          (!options.deletedOnly || row.deleted_at) &&
          (!where || Object.entries(where).every(([key, value]) => row[key] === value)),
      )
      .slice(
        Number(options.offset ?? 0),
        Number(options.offset ?? 0) + Number(options.limit ?? 10000),
      ),
  );
};
db.remove = async (_plugin, table, id) => {
  const row = (table === 'folders' ? folders : documents).find((row) => row.id === id)!;
  row.deleted_at = new Date().toISOString();
  return structuredClone(row);
};
db.reorderNotes = async (move) => {
  const source = (move.kind === 'folder' ? folders : documents).find((row) => row.id === move.id)!;
  source[move.kind === 'folder' ? 'parent_id' : 'folder_id'] = move.parentId;
  const siblings = [
    ...folders
      .filter((row) => (row.parent_id ?? null) === move.parentId)
      .map((row) => ({ row, kind: 'folder' })),
    ...documents
      .filter((row) => (row.folder_id ?? null) === move.parentId)
      .map((row) => ({ row, kind: 'note' })),
  ]
    .filter((item) => item.row !== source)
    .sort((a, b) => Number(a.row.sort_order ?? 0) - Number(b.row.sort_order ?? 0));
  const index = move.before
    ? siblings.findIndex(
        (item) => item.row.id === move.before!.id && item.kind === move.before!.kind,
      )
    : siblings.length;
  siblings.splice(index < 0 ? siblings.length : index, 0, { row: source, kind: move.kind });
  siblings.forEach((item, index) => (item.row.sort_order = (index + 1) * 1024));
  return structuredClone(source);
};
db.insert = async (_plugin, table, values) => {
  const row = { ...values, id: crypto.randomUUID(), version: 1 };
  (table === 'folders' ? folders : documents).push(row);
  return structuredClone(row);
};
db.update = async (_plugin, table, id, values, expected) => {
  const row = (table === 'folders' ? folders : documents).find((row) => row.id === id)!;
  if (expected && row.version !== expected)
    throw Object.assign(new Error('版本冲突'), { code: 'VERSION_CONFLICT' });
  Object.assign(row, structuredClone(values), { version: Number(row.version ?? 0) + 1 });
  return structuredClone(row);
};
Object.assign(window, { noteFixture: { documents, folders, store } });
const client = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/notes?id=sample']}>
      <PluginUIProvider>
        <main className="content" style={{ height: '100vh', boxSizing: 'border-box' }}>
          <NotesWorkspace />
        </main>
      </PluginUIProvider>
    </MemoryRouter>
  </QueryClientProvider>,
);
