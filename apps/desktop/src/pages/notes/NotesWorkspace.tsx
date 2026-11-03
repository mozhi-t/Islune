import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { open } from '@tauri-apps/plugin-dialog';
import { FilePlus2, PanelLeftOpen } from 'lucide-react';
import { Button, Empty } from '@islune/ui';
import { PageHeader } from '../../components/PageHeader';
import { QueryError } from '../../components/QueryState';
import { useRecords } from '../../hooks/useRecords';
import { call, jsonArray, number, settings, text } from '../../services/core';
import { loadRecentNotes, recordRecentNote, type RecentNote } from '../../services/recent';
import { useAppStore } from '../../stores/app';
import { NoteEditor } from './Notes';
import { NotesSidebar } from './NotesSidebar';
import { readNote, type NoteDocument } from './note-format';
import './notes.css';

export default function NotesWorkspace() {
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState('');
  const [recent, setRecent] = useState<RecentNote[]>([]);
  const [width, setWidth] = useState(270);
  const [collapsed, setCollapsed] = useState(false);
  const [live, setLive] = useState<{ id: string; content: NoteDocument } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const notify = useAppStore((state) => state.notify);
  const client = useQueryClient();
  const records = useRecords('official.notes', 'documents', {
    orderBy: 'updated_at',
    descending: true,
    ...(filter === 'trash' ? { includeDeleted: true, deletedOnly: true } : {}),
  });
  const folders = useRecords('official.notes', 'folders');
  const selected = records.rows.find((row) => row.id === params.get('id'));
  useEffect(() => {
    let active = true;
    void loadRecentNotes()
      .then((value) => {
        if (active) setRecent(value);
      })
      .catch(() => {});
    void settings
      .get<number>('ui.notes.sidebarWidth')
      .then((value) => {
        if (active && typeof value === 'number') setWidth(Math.min(440, Math.max(230, value)));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!selected) return;
    setGroup(text(selected, 'folder_id'));
    let active = true;
    void recordRecentNote(selected.id)
      .then((value) => {
        if (active) setRecent(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [selected?.id]);
  const rows = useMemo(
    () =>
      records.rows.filter(
        (row) =>
          (filter !== 'recent' || recent.some((item) => item.id === row.id)) &&
          (filter !== 'favorites' || number(row, 'favorite')) &&
          `${text(row, 'title')} ${text(row, 'plain_text')} ${jsonArray(row, 'tags').join(' ')}`
            .toLowerCase()
            .includes(search.toLowerCase()),
      ),
    [records.rows, filter, recent, search],
  );
  const onDeleted = useCallback(() => setParams({}), [setParams]);
  const onDocumentChange = useCallback(
    (id: string, content: NoteDocument) => setLive({ id, content }),
    [],
  );
  const document = useMemo<NoteDocument | null>(() => {
    try {
      return selected
        ? live?.id === selected.id
          ? live.content
          : readNote(selected.content, selected.id)
        : null;
    } catch {
      /* The editor displays the format error without writing. */
      return null;
    }
  }, [selected, live]);
  async function create() {
    try {
      const row = await records.insert.mutateAsync({
        title: '未命名笔记',
        content: { format: 'islune.note', blocks: [] },
        folder_id: group || null,
        sort_order:
          Math.max(
            0,
            ...records.rows
              .filter((row) => text(row, 'folder_id') === group)
              .map((row) => number(row, 'sort_order')),
            ...folders.rows
              .filter((row) => text(row, 'parent_id') === group)
              .map((row) => number(row, 'sort_order')),
          ) + 1024,
      });
      setFilter('all');
      setSearch('');
      setParams({ id: row.id });
    } catch {
      /* useRecords reports the error. */
    }
  }
  async function importMarkdown() {
    try {
      const path = await open({
        filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }],
        multiple: false,
      });
      if (typeof path !== 'string') return;
      const data = await call<{
        content: string;
        name: string;
        importedImages: number;
        warnings: string[];
      }>('note_import', { path });
      const row = await records.insert.mutateAsync({
        title: data.name.replace(/\.(md|markdown|txt)$/i, ''),
        content: { format: 'islune.note', blocks: [] },
        import_markdown: data.content,
        folder_id: group || null,
      });
      setFilter('all');
      setSearch('');
      setParams({ id: row.id });
      notify(
        data.importedImages
          ? `Markdown 和 ${data.importedImages} 张本地图片已导入`
          : 'Markdown 已导入',
      );
      if (data.warnings.length) notify(data.warnings.join(' '));
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  }
  return (
    <div className="notes-page">
      <PageHeader title="笔记" />
      <QueryError
        error={records.error || folders.error}
        retry={() => {
          void records.refetch();
          void folders.refetch();
        }}
      />
      <div
        className={`notes-workspace ${collapsed ? 'sidebar-collapsed' : ''}`}
        style={{ '--notes-sidebar-width': `${width}px` } as React.CSSProperties}
        ref={host}
      >
        <NotesSidebar
          rows={rows}
          allRows={records.rows}
          folders={folders.rows}
          selected={selected}
          document={document}
          group={group}
          onGroup={setGroup}
          onSelect={(id) => setParams({ id })}
          onCreate={() => void create()}
          onRefresh={() => client.invalidateQueries({ queryKey: ['records'] })}
          onLocate={() => {
            setSearch('');
            if (filter !== 'trash') setFilter('all');
          }}
          onClose={() => setCollapsed(true)}
          search={search}
          onSearch={setSearch}
          filter={filter}
          onFilter={(value) => {
            setFilter(value);
            if (value === 'trash' || filter === 'trash') setParams({});
          }}
          onImport={() => void importMarkdown()}
        />
        <div
          className="notes-width-resizer"
          role="separator"
          tabIndex={0}
          aria-label="调整文档栏宽度"
          aria-orientation="vertical"
          aria-valuemin={230}
          aria-valuemax={440}
          aria-valuenow={Math.round(width)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault();
              const value = Math.min(
                440,
                Math.max(230, width + (event.key === 'ArrowRight' ? 10 : -10)),
              );
              setWidth(value);
              void settings.set('ui.notes.sidebarWidth', value).catch(() => {});
            }
          }}
          onPointerDown={(event) => {
            const target = event.currentTarget;
            target.setPointerCapture(event.pointerId);
            let latest = width;
            const move = (event: PointerEvent) => {
              latest = Math.min(
                440,
                Math.max(230, event.clientX - host.current!.getBoundingClientRect().left),
              );
              setWidth(latest);
            };
            const end = () => {
              target.removeEventListener('pointermove', move);
              target.removeEventListener('pointerup', end);
              target.removeEventListener('pointercancel', end);
              void settings.set('ui.notes.sidebarWidth', latest).catch(() => {});
            };
            target.addEventListener('pointermove', move);
            target.addEventListener('pointerup', end);
            target.addEventListener('pointercancel', end);
          }}
        />
        <div className="notes-main">
          <Button
            className="notes-open-sidebar"
            variant="ghost"
            aria-label="展开文档栏"
            onClick={() => setCollapsed(false)}
          >
            <PanelLeftOpen size={17} />
          </Button>
          {selected ? (
            <NoteEditor
              key={selected.id}
              note={selected}
              folders={folders.rows}
              trash={filter === 'trash'}
              onDeleted={onDeleted}
              onDocumentChange={onDocumentChange}
            />
          ) : (
            <Empty
              title={records.isLoading ? '正在读取笔记…' : '选择一篇笔记'}
              description="从左侧文档树继续，或新建一篇笔记。"
              action={
                <Button onClick={() => void create()}>
                  <FilePlus2 size={16} />
                  新建笔记
                </Button>
              }
            />
          )}
        </div>
      </div>
    </div>
  );
}
