import { createRoot } from 'react-dom/client';
import { MemoryRouter } from '../../../apps/desktop/node_modules/react-router/dist/development/index.mjs';
import {
  QueryClient,
  QueryClientProvider,
} from '../../../apps/desktop/node_modules/@tanstack/react-query/build/modern/index.js';
import { PluginUIProvider } from '@workspace/plugin-sdk/ui';
import '@workspace/plugin-sdk/ui/styles.css';
import Fragments from '../../../apps/desktop/src/pages/fragments/Fragments';
import {
  normalizeFragment,
  fragmentTags,
  fragmentText,
  type FragmentDocument,
} from '../../../apps/desktop/src/pages/fragments/fragment-model';
import { useAppStore } from '../../../apps/desktop/src/stores/app';
import type { Row } from '../../../apps/desktop/src/services/core';
const rows: Row[] = [
  {
    id: 'first',
    content: '把一闪而过的想法记下来。 #学习/前端\n下次再读，也许会有新的连接。',
    created_at: '2026-11-04T01:30:00Z',
    updated_at: '2026-11-04T01:30:00Z',
    version: 1,
    attachment_ids: [],
  },
  {
    id: 'second',
    content: '给自己留一点慢慢思考的时间。 #生活',
    created_at: '2026-11-03T12:45:00Z',
    updated_at: '2026-11-03T12:45:00Z',
    version: 1,
    attachment_ids: [],
  },
];
const notifications: string[] = [];
useAppStore.setState({
  notify: (message) => {
    notifications.push(message);
  },
});
const normalize = (row: Row) => {
  const document =
    (row.document as FragmentDocument | undefined) ??
    normalizeFragment({
      type: 'doc',
      content: String(row.content ?? '')
        .split('\n')
        .map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })),
    });
  row.document = document;
  row.content = fragmentText(document.doc);
  row.tags = fragmentTags(document.doc);
  return row;
};
rows.forEach(normalize);
const tree = () => {
  const tags = new Map<
    string,
    { id: string; name: string; path: string; parentId: string | null; notes: Set<string> }
  >();
  for (const row of rows.filter((r) => !r.deleted_at))
    for (const path of row.tags as string[]) {
      const segments = path.split('/');
      for (let i = 0; i < segments.length; i++) {
        const part = segments.slice(0, i + 1).join('/');
        if (!tags.has(part))
          tags.set(part, {
            id: part,
            name: segments[i],
            path: part,
            parentId: i ? segments.slice(0, i).join('/') : null,
            notes: new Set(),
          });
        tags.get(part)!.notes.add(row.id);
      }
    }
  return [...tags.values()].map(({ notes, ...t }) => ({ ...t, count: notes.size }));
};
Object.assign(window, {
  isTauri: true,
  fragmentFixture: { rows, notifications },
  __TAURI_INTERNALS__: {
    invoke: async (command: string, args: Record<string, any>) => {
      if (command === 'setting_get') return JSON.parse(localStorage.getItem(args.key) ?? 'null');
      if (command === 'setting_set') {
        localStorage.setItem(args.key, JSON.stringify(args.value));
        return null;
      }
      if (command === 'database_request') {
        const { operation, payload } = args;
        if (operation === 'fragments.tagTree') return tree();
        if (operation === 'fragments.list')
          return {
            items: structuredClone(
              rows
                .filter(
                  (r) =>
                    Boolean(r.deleted_at) === Boolean(payload.deletedOnly) &&
                    (!payload.tagPath ||
                      (r.tags as string[]).some(
                        (t) => t === payload.tagPath || t.startsWith(payload.tagPath + '/'),
                      )),
                )
                .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))),
            ),
            nextCursor: null,
          };
        if (operation === 'select')
          return structuredClone(rows.filter((r) => r.id === payload.where.id && !r.deleted_at));
        if (operation === 'insert') {
          const row = normalize({
            ...payload.values,
            id: crypto.randomUUID(),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            version: 1,
          });
          rows.push(row);
          return structuredClone(row);
        }
        const row = rows.find((r) => r.id === payload.where.id)!;
        if (operation === 'update') {
          if (payload.expectedVersion !== row.version)
            throw { message: '笔记已在另一处更新', code: 'VERSION_CONFLICT' };
          Object.assign(row, payload.values, { version: Number(row.version) + 1 });
          normalize(row);
        }
        if (operation === 'delete') row.deleted_at = new Date().toISOString();
        if (operation === 'restore') row.deleted_at = null;
        if (operation === 'purge') rows.splice(rows.indexOf(row), 1);
        return structuredClone(row);
      }
      if (command === 'external_open') return null;
      throw new Error(`Unsupported fixture command: ${command}`);
    },
  },
});
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider
    client={
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      })
    }
  >
    <MemoryRouter>
      <PluginUIProvider>
        <main className="content" style={{ height: '100vh', boxSizing: 'border-box' }}>
          <Fragments />
        </main>
      </PluginUIProvider>
    </MemoryRouter>
  </QueryClientProvider>,
);
