import { createRoot } from 'react-dom/client';
import { MemoryRouter } from '../../../apps/desktop/node_modules/react-router/dist/development/index.mjs';
import {
  QueryClient,
  QueryClientProvider,
} from '../../../apps/desktop/node_modules/@tanstack/react-query/build/modern/index.js';
import { PluginUIProvider, Toast } from '@workspace/plugin-sdk/ui';
import '@workspace/plugin-sdk/ui/styles.css';
import NotesWorkspace from '../../../apps/desktop/src/pages/notes/NotesWorkspace';
import { db, settings, type Row } from '../../../apps/desktop/src/services/core';
import { useAppStore } from '../../../apps/desktop/src/stores/app';
const trashFlow = new URLSearchParams(location.search).has('trashFlow');
if (!trashFlow)
  useAppStore.setState({
    notify: (message) => console.error('Note fixture notification:', message),
  });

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
const workload = new URLSearchParams(location.search);
if (workload.has('deepPath')) {
  let parent = 'nested';
  for (const [index, name] of [
    '跨部门协作项目',
    '设计系统与组件规范',
    '桌面工作台功能迭代',
    '笔记工作区交互记录',
    '本周需要确认的事项',
  ].entries()) {
    const id = `deep-folder-${index}`;
    folders.push({ id, name, parent_id: parent });
    parent = id;
  }
  documents[0].folder_id = parent;
}
const directoryCount = Math.min(5000, Number(workload.get('directoryCount')) || 0);
for (let index = 0; index < directoryCount; index++) {
  documents.push({
    id: `directory-${index}`,
    title: `性能验证笔记 ${String(index).padStart(4, '0')}`,
    folder_id: 'nested',
    tags: [],
    locked: 0,
    version: 1,
    content: { format: 'islune.note', blocks: [] },
    plain_text: '',
  });
}
const headingCount = Math.min(3000, Number(workload.get('headingCount')) || 0);
if (headingCount) {
  documents[0].content = {
    format: 'islune.note',
    blocks: Array.from({ length: headingCount }, (_, index) => ({
      ...block(`heading-${index}`, `第 ${index + 1} 个标题`),
      type: 'heading',
      attrs: { level: index === 0 ? 1 : index % 5 === 0 ? 2 : 3 },
    })),
  };
}
const store = new Map<string, unknown>([
  ['ui.notes.sidebar', { expanded: ['root', 'nested', '__ungrouped'], ratio: 65 }],
]);
const revisions: Row[] = [];
const historyNow = Date.now();
const historyBlock = (value: string) => ({
  format: 'islune.note',
  blocks: [block('first', value), block('second', '第二段保留自己的修订号')],
});
for (const [index, minutes, previous, current] of [
  [0, 65, '', '最初正文'],
  [1, 8, '最初正文', '删除之前的正文'],
  [2, 2, '删除之前的正文', '新增之后的正文'],
] as const) {
  revisions.push({
    id: `history-${index}`,
    document_id: 'sample',
    content: historyBlock(previous),
    result_content: historyBlock(current),
    created_at: new Date(historyNow - minutes * 60000).toISOString(),
    document_version: index + 1,
    operation: index === 0 ? 'create' : 'edit',
    summary: { added: index === 0 ? 2 : 0, modified: index === 0 ? 0 : 1 },
  });
}
db.noteHistory = async ({ documentId, from, to, cursor, limit = 100 }) => {
  const sorted = revisions
    .filter(
      (r) =>
        r.document_id === documentId &&
        (!from || String(r.created_at) >= from) &&
        (!to || String(r.created_at) <= to),
    )
    .sort(
      (a, b) =>
        String(b.created_at).localeCompare(String(a.created_at)) ||
        Number(b.document_version) - Number(a.document_version) ||
        b.id.localeCompare(a.id),
    );
  const start = cursor ? sorted.findIndex((r) => r.id === cursor.id) + 1 : 0;
  const items = structuredClone(sorted.slice(start, start + limit));
  const last = items.at(-1);
  return {
    items: items as import('../../../apps/desktop/src/pages/notes/note-history').HistoryEvent[],
    cursor:
      sorted.length > start + items.length && last
        ? { id: last.id, time: String(last.created_at), version: Number(last.document_version) }
        : null,
  };
};
db.noteHistoryDetail = async (id, revisionId) => {
  const row = revisions.find((r) => r.document_id === id && r.id === revisionId);
  if (!row) throw new Error('历史记录不存在');
  return structuredClone(row);
};
db.restoreNoteHistory = async (id, revisionId, expectedVersion) => {
  const row = documents.find((r) => r.id === id)!;
  if (row.locked) throw new Error('笔记已锁定');
  if (row.version !== expectedVersion) throw new Error('数据已在另一处更新');
  const source = await db.noteHistoryDetail(id, revisionId);
  const before = structuredClone(row.content);
  row.content = structuredClone(source.result_content ?? source.content);
  row.version = expectedVersion + 1;
  revisions.push({
    id: crypto.randomUUID(),
    document_id: id,
    content: before,
    result_content: structuredClone(row.content),
    created_at: new Date().toISOString(),
    document_version: row.version,
    operation: 'restore',
    source_revision_id: revisionId,
    summary: { modified: 1 },
  });
  return structuredClone(row);
};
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
          !row.purged_at &&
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
  if (table === 'folders') {
    folders
      .filter((folder) => folder.parent_id === id)
      .forEach((folder) => (folder.parent_id = row.parent_id));
    documents
      .filter((note) => note.folder_id === id)
      .forEach((note) => (note.folder_id = row.parent_id));
  }
  row.deleted_at = new Date().toISOString();
  return structuredClone(row);
};
db.changeNoteTrash = async (id, operation, version) => {
  const note = documents.find((row) => row.id === id && !row.purged_at);
  if (!note || (version !== undefined && note.version !== version)) throw new Error('记录不存在');
  if (operation === 'delete') note.deleted_at = new Date().toISOString();
  if (operation === 'restore') note.deleted_at = null;
  if (operation === 'purge') note.purged_at = new Date().toISOString();
  note.version = Number(note.version) + 1;
  return structuredClone(note);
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
Object.assign(window, { noteFixture: { documents, folders, store, revisions } });
function FixtureToasts() {
  const { toasts, dismissToast } = useAppStore();
  return toasts.map((entry) => (
    <Toast
      key={entry.id}
      kind={entry.kind}
      duration={entry.duration}
      action={entry.action}
      onClose={() => dismissToast(entry.id)}
    >
      {entry.message}
    </Toast>
  ));
}
const client = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/notes?id=sample']}>
      <PluginUIProvider>
        <main className="content" style={{ height: '100vh', boxSizing: 'border-box' }}>
          <NotesWorkspace />
          {trashFlow && <FixtureToasts />}
        </main>
      </PluginUIProvider>
    </MemoryRouter>
  </QueryClientProvider>,
);
