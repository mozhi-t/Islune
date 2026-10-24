import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import AttachmentImage, { attachmentImageNode, extractAttachmentIds } from './AttachmentImage';
import { NoteResources } from './NoteResources';
import { TableKit } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { Markdown } from '@tiptap/markdown';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  Bold,
  Code,
  Download,
  FileText,
  FolderPlus,
  History,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListChecks,
  Plus,
  Quote,
  Star,
  Table,
  Trash2,
  Upload,
} from 'lucide-react';
import { Button, confirmDialog, Dialog, DialogFooter, Empty, Input } from '@islune/ui';
import { PageHeader } from '../../components/PageHeader';
import { QueryError } from '../../components/QueryState';
import { useRecords } from '../../hooks/useRecords';
import { call, db, jsonArray, number, settings, text, type Row } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { registerSave } from '../../services/autosave';
import { VirtualList } from '../../components/VirtualList';
import { loadRecentNotes, recordRecentNote, type RecentNote } from '../../services/recent';

const parseTags = (value: string) => [
  ...new Set(
    value
      .split(/[,，]/)
      .map((tag) => tag.trim())
      .filter(Boolean),
  ),
];

export default function Notes() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [folderModal, setFolderModal] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [recent, setRecent] = useState<RecentNote[]>([]);
  const visited = useRef<string | undefined>(undefined);
  const recentMounted = useRef(false);
  const records = useRecords('official.notes', 'documents', {
    orderBy: 'updated_at',
    descending: true,
    ...(filter === 'trash' ? { includeDeleted: true, deletedOnly: true } : {}),
  });
  const folders = useRecords('official.notes', 'folders');
  const selected = records.rows.find((r) => r.id === searchParams.get('id'));
  const notify = useAppStore((s) => s.notify);
  useEffect(() => {
    recentMounted.current = true;
    void loadRecentNotes()
      .then((value) => {
        if (recentMounted.current) setRecent(value);
      })
      .catch((error) => notify(`最近访问读取失败：${error.message}`, 'error'));
    return () => {
      recentMounted.current = false;
    };
  }, [notify]);
  useEffect(() => {
    const id = selected?.id;
    if (!id || visited.current === id) {
      if (!id) visited.current = undefined;
      return;
    }
    visited.current = id;
    void recordRecentNote(id)
      .then((value) => {
        if (recentMounted.current) setRecent(value);
      })
      .catch((error) => notify(`最近访问保存失败：${error.message}`, 'error'));
  }, [selected?.id, notify]);
  const recentOrder = new Map(recent.map((entry, index) => [entry.id, index]));
  const recentTimes = new Map(recent.map((entry) => [entry.id, entry.time]));
  const rows = records.rows.filter(
    (r) =>
      (filter !== 'recent' || recentOrder.has(r.id)) &&
      (filter !== 'favorites' || number(r, 'favorite')) &&
      (!filter.startsWith('folder:') || text(r, 'folder_id') === filter.slice(7)) &&
      `${text(r, 'title')} ${text(r, 'plain_text')} ${jsonArray(r, 'tags').join(' ')}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  if (filter === 'recent') rows.sort((a, b) => recentOrder.get(a.id)! - recentOrder.get(b.id)!);
  async function create() {
    try {
      const row = await records.insert.mutateAsync({
        title: '未命名笔记',
        content: { type: 'doc', content: [{ type: 'paragraph' }] },
        plain_text: '',
        ...(filter.startsWith('folder:') ? { folder_id: filter.slice(7) } : {}),
      });
      setFilter('all');
      setSearchParams({ id: row.id });
    } catch {
      /* useRecords reports mutation errors. */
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
        content: {
          type: 'doc',
          content: [{ type: 'paragraph' }],
        },
        plain_text: '',
        import_markdown: data.content,
      });
      setFilter('all');
      setSearchParams({ id: row.id });
      notify(
        data.importedImages
          ? `Markdown 和 ${data.importedImages} 张本地图片已导入`
          : 'Markdown 已导入',
      );
      if (data.warnings.length) notify(data.warnings.join(' '));
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }
  return (
    <>
      <PageHeader
        title="笔记"
        description="把想法写下来，让思绪慢慢成形。"
        actions={
          <>
            <Button onClick={importMarkdown}>
              <Upload size={14} />
              导入 Markdown
            </Button>
            <Button variant="primary" onClick={create}>
              <Plus size={15} />
              新建笔记
            </Button>
          </>
        }
      />
      <QueryError error={records.error} retry={records.refetch} />
      <div className="split-view surface">
        <aside className="list-pane">
          <div className="list-toolbar">
            <Input
              placeholder="搜索笔记…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Button variant="ghost" aria-label="新建文件夹" onClick={() => setFolderModal(true)}>
              <FolderPlus size={16} />
            </Button>
          </div>
          <select
            aria-label="笔记分类"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
              setSearchParams({});
            }}
          >
            <option value="all">全部笔记</option>
            <option value="recent">最近访问</option>
            <option value="favorites">收藏笔记</option>
            {folders.rows.map((f) => (
              <option key={f.id} value={`folder:${f.id}`}>
                {text(f, 'name')}
              </option>
            ))}
            <option value="trash">回收站</option>
          </select>
          <div style={{ marginTop: 12, height: 'calc(100vh - 405px)' }}>
            {rows.length > 0 && (
              <VirtualList
                items={rows}
                rowHeight={105}
                render={(row) => (
                  <button
                    key={row.id}
                    className={`record-card ${selected?.id === row.id ? 'selected' : ''}`}
                    onClick={() => setSearchParams({ id: row.id })}
                  >
                    <strong>
                      {number(row, 'favorite') ? '☆ ' : ''}
                      {text(row, 'title', '未命名笔记')}
                    </strong>
                    <p>{text(row, 'plain_text', '开始记录你的想法…').slice(0, 70)}</p>
                    <small>
                      {filter === 'recent'
                        ? `访问于 ${new Date(recentTimes.get(row.id)!).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
                        : text(row, 'updated_at').slice(0, 10)}
                      {jsonArray(row, 'tags').length
                        ? ` · ${jsonArray(row, 'tags').slice(0, 2).join(' · ')}`
                        : ''}
                    </small>
                  </button>
                )}
              />
            )}
            {!rows.length && (
              <Empty
                title={
                  filter === 'trash'
                    ? '回收站是空的'
                    : filter === 'recent'
                      ? '还没有访问记录'
                      : '这里还没有笔记'
                }
              />
            )}
          </div>
        </aside>
        {selected ? (
          <NoteEditor
            key={selected.id}
            note={selected}
            folders={folders.rows}
            trash={filter === 'trash'}
            onDeleted={() => setSearchParams({})}
          />
        ) : (
          <Empty
            title="给想法一个落点"
            description="选择一篇笔记继续，或者从空白开始。"
            action={
              <Button onClick={create}>
                <Plus size={14} />
                写下第一笔
              </Button>
            }
          />
        )}
      </div>
      <Dialog open={folderModal} onOpenChange={setFolderModal} title="新建文件夹">
        <Input
          placeholder="文件夹名称"
          value={folderName}
          onChange={(e) => setFolderName(e.target.value)}
        />
        <DialogFooter>
          <Button
            variant="primary"
            disabled={!folderName.trim()}
            onClick={async () => {
              try {
                await folders.insert.mutateAsync({ name: folderName.trim() });
                setFolderModal(false);
                setFolderName('');
              } catch {
                /* useRecords reports mutation errors. */
              }
            }}
          >
            创建
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
function NoteEditor({
  note,
  folders,
  trash,
  onDeleted,
}: {
  note: Row;
  folders: Row[];
  trash: boolean;
  onDeleted: () => void;
}) {
  const client = useQueryClient();
  const notify = useAppStore((s) => s.notify);
  const navigate = useNavigate();
  const [title, setTitle] = useState(text(note, 'title'));
  const [saveState, setSaveState] = useState('已保存');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<Row[]>([]);
  const [linkModal, setLinkModal] = useState(false);
  const [url, setUrl] = useState('');
  const [tags, setTags] = useState(jsonArray(note, 'tags').join(', '));
  const dirty = useRef(false);
  const titleRef = useRef(title);
  const saveQueue = useRef(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapshot = useRef({
    content: note.content as object,
    plain_text: text(note, 'plain_text'),
    tags: jsonArray(note, 'tags'),
  });
  const version = useRef(number(note, 'version'));
  const pending = useRef(0);
  const blocked = useRef(false);
  const [conflict, setConflict] = useState(false);
  const draftQueue = useRef(Promise.resolve());
  const editRevision = useRef(0);
  const actionLock = useRef(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [savedEpoch, setSavedEpoch] = useState(0);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        link: { protocols: ['islune'], openOnClick: false, HTMLAttributes: { target: null } },
      }),
      AttachmentImage,
      TableKit,
      TaskList,
      TaskItem.configure({ nested: true }),
      Markdown,
    ],
    content: note.content as object,
    editable: !trash,
    onUpdate: ({ editor: current }) => {
      snapshot.current = {
        ...snapshot.current,
        content: current.getJSON(),
        plain_text: current.getText(),
      };
      editRevision.current++;
      dirty.current = true;
      setSaveState('尚未保存');
    },
  });
  const persistDraft = useCallback(() => {
    const value = { title: titleRef.current, ...snapshot.current, version: version.current };
    const write = async () => {
      await settings.set(`draft.notes.${note.id}`, value);
    };
    draftQueue.current = draftQueue.current.catch(() => {}).then(write);
    return draftQueue.current;
  }, [note.id]);
  const clearDraft = useCallback(
    (revision: number) => {
      const write = async () => {
        if (editRevision.current === revision && !dirty.current)
          await settings.set(`draft.notes.${note.id}`, null);
      };
      draftQueue.current = draftQueue.current.catch(() => {}).then(write);
      return draftQueue.current;
    },
    [note.id],
  );
  const flush = useCallback(async () => {
    if (!dirty.current || trash) return saveQueue.current;
    if (blocked.current) throw new Error('这篇笔记已有更新版本，请先另存草稿或载入最新版本');
    const revision = editRevision.current;
    const values = {
      title: titleRef.current || '未命名笔记',
      ...snapshot.current,
      import_markdown: '',
    };
    dirty.current = false;
    pending.current++;
    setSaveState('正在保存…');
    const write = async () => {
      try {
        if (blocked.current)
          throw Object.assign(new Error('笔记版本已变化，本地草稿已保留'), {
            code: 'VERSION_CONFLICT',
          });
        const saved = await db.update(
          'official.notes',
          'documents',
          note.id,
          values,
          version.current,
        );
        version.current = number(saved, 'version');
        if (!dirty.current && pending.current === 1 && editRevision.current === revision) {
          await clearDraft(revision);
          if (!dirty.current) setSaveState('已保存');
        } else await persistDraft();
        await client.invalidateQueries({ queryKey: ['records', 'official.notes', 'documents'] });
      } catch (e) {
        dirty.current = true;
        if ((e as { code?: string }).code === 'VERSION_CONFLICT') {
          blocked.current = true;
          setConflict(true);
          setSaveState('版本冲突，草稿已保留');
        } else setSaveState('保存失败，保留草稿');
        await persistDraft().catch(() => {});
        notify((e as Error).message, 'error');
        throw e;
      } finally {
        pending.current--;
        setSavedEpoch((value) => value + 1);
      }
    };
    saveQueue.current = saveQueue.current.catch(() => {}).then(write);
    return saveQueue.current;
  }, [note.id, trash, persistDraft, clearDraft, client, notify]);
  function scheduleSave() {
    setSaveState('尚未保存');
    void persistDraft().catch(() => {});
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void flush().catch(() => {});
    }, 650);
  }
  function runAction(action: () => Promise<unknown>) {
    void action().catch((error) =>
      notify(error instanceof Error ? error.message : '操作失败，请重试', 'error'),
    );
  }
  useEffect(() => {
    titleRef.current = title;
  }, [title]);
  useEffect(() => {
    const durableSave = async () => {
      try {
        await flush();
      } catch {
        await persistDraft();
      }
    };
    const unregister = registerSave(`notes.${note.id}`, durableSave);
    return () => {
      void durableSave()
        .then(unregister)
        .catch(() => {
          /* Keep the callback available when neither document nor draft could be saved. */
        });
    };
  }, [flush, note.id, persistDraft]);
  useEffect(() => {
    if (!editor) return;
    const onChange = () => {
      if (timer.current) clearTimeout(timer.current);
      void persistDraft().catch(() => {});
      timer.current = setTimeout(() => {
        void flush().catch(() => {});
      }, 650);
    };
    editor.on('update', onChange);
    return () => {
      editor.off('update', onChange);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [editor, flush, persistDraft]);
  useEffect(() => {
    if (!editor) return;
    let disposed = false;
    void settings
      .get<{
        title: string;
        content: object;
        plain_text?: string;
        tags?: string[];
        version?: number;
      }>(`draft.notes.${note.id}`)
      .then((draft) => {
        if (disposed || dirty.current) return;
        if (!draft) {
          if (typeof note.import_markdown === 'string' && note.import_markdown)
            editor.commands.setContent(note.import_markdown, { contentType: 'markdown' });
          return;
        }
        setTitle(draft.title);
        titleRef.current = draft.title;
        editor.commands.setContent(draft.content, { emitUpdate: false });
        const draftTags = Array.isArray(draft.tags)
          ? draft.tags.filter((tag) => typeof tag === 'string')
          : jsonArray(note, 'tags');
        setTags(draftTags.join(', '));
        snapshot.current = {
          content: editor.getJSON(),
          plain_text: editor.getText(),
          tags: draftTags,
        };
        dirty.current = true;
        editRevision.current++;
        const sourceVersion =
          Number.isSafeInteger(draft.version) && Number(draft.version) > 0
            ? Number(draft.version)
            : -1;
        if (sourceVersion !== version.current) {
          version.current = sourceVersion;
          blocked.current = true;
          setConflict(true);
          setSaveState('草稿与当前版本不同，请保留副本或载入最新');
        } else setSaveState('已恢复未保存草稿');
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, [editor, note.id]);
  useEffect(() => {
    if (!editor || number(note, 'version') === version.current || pending.current) return;
    if (dirty.current) {
      blocked.current = true;
      setConflict(true);
      setSaveState('检测到其他设备更新，草稿已保留');
      void persistDraft().catch(() => {});
    } else {
      version.current = number(note, 'version');
      titleRef.current = text(note, 'title');
      setTitle(titleRef.current);
      setTags(jsonArray(note, 'tags').join(', '));
      editor.commands.setContent(note.content as object, { emitUpdate: false });
      snapshot.current = {
        content: editor.getJSON(),
        plain_text: editor.getText(),
        tags: jsonArray(note, 'tags'),
      };
    }
  }, [note.version, editor, savedEpoch]);
  async function updateMetadata(values: Record<string, unknown>) {
    if (actionLock.current) return;
    try {
      await flush();
      const row = await db.update('official.notes', 'documents', note.id, values, version.current);
      version.current = number(row, 'version');
      await client.invalidateQueries({ queryKey: ['records'] });
    } catch (e) {
      if ((e as { code?: string }).code === 'VERSION_CONFLICT') {
        blocked.current = true;
        setConflict(true);
      }
      notify((e as Error).message, 'error');
    }
  }
  async function resolveDraft(copy: boolean) {
    if (actionLock.current) return;
    actionLock.current = true;
    try {
      if (
        !copy &&
        !(await confirmDialog({
          title: '载入最新版本？',
          description: '本地草稿将被最新版本替换。需要保留时请先另存副本。',
          confirmLabel: '替换本地草稿',
          variant: 'danger',
        }))
      )
        return;
      setActionBusy(true);
      blocked.current = true;
      editor?.setEditable(false);
      await saveQueue.current.catch(() => {});
      const revision = editRevision.current;
      if (copy) {
        const row = await db.insert('official.notes', 'documents', {
          title: `${titleRef.current}（本地副本）`,
          ...snapshot.current,
        });
        if (revision !== editRevision.current) {
          await persistDraft();
          notify('副本已保存，原草稿中仍有较新的修改');
          return;
        }
        dirty.current = false;
        await clearDraft(revision);
        await client.invalidateQueries({ queryKey: ['records'] });
        navigate(`/notes?id=${row.id}`);
      } else {
        const [row] = await db.select('official.notes', 'documents', { where: { id: note.id } });
        if (!row) throw new Error('原笔记已删除，请另存本地副本');
        if (revision !== editRevision.current) throw new Error('草稿刚发生变化，已保留本地内容');
        version.current = number(row, 'version');
        dirty.current = false;
        titleRef.current = text(row, 'title');
        setTitle(titleRef.current);
        setTags(jsonArray(row, 'tags').join(', '));
        editor?.commands.setContent(row.content as object, { emitUpdate: false });
        snapshot.current = {
          content: row.content as object,
          plain_text: text(row, 'plain_text'),
          tags: jsonArray(row, 'tags'),
        };
        await clearDraft(revision);
        setSaveState('已载入最新版本');
      }
      blocked.current = false;
      setConflict(false);
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally {
      actionLock.current = false;
      setActionBusy(false);
      editor?.setEditable(!trash);
    }
  }
  const keepCopy = () => resolveDraft(true);
  const loadLatest = () => resolveDraft(false);
  async function remove(permanent = false) {
    if (actionLock.current) return;
    const targetId = note.id;
    actionLock.current = true;
    try {
      if (
        !(await confirmDialog({
          title: permanent ? '永久删除这篇笔记？' : '将笔记移入回收站？',
          description: permanent ? '此操作无法撤销。' : '移入回收站后，可以恢复这篇笔记。',
          confirmLabel: permanent ? '永久删除' : '移入回收站',
          variant: 'danger',
        }))
      )
        return;
      setActionBusy(true);
      await flush();
      await call('database_request', {
        pluginId: 'official.notes',
        operation: permanent ? 'purge' : 'delete',
        payload: { table: 'documents', where: { id: targetId } },
      });
      await client.invalidateQueries({ queryKey: ['records'] });
      onDeleted();
    } finally {
      actionLock.current = false;
      setActionBusy(false);
    }
  }
  async function exportMarkdown() {
    if (!editor) return;
    await flush();
    const safeTitle = (title || '笔记').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
    const path = await save({
      defaultPath: `${safeTitle}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (path) {
      await call('note_export', {
        path,
        content: `# ${title}\n\n${editor.getMarkdown()}`,
        attachmentIds: extractAttachmentIds(editor.getJSON()),
      });
      notify('笔记和图片附件已导出');
    }
  }
  async function importImage() {
    const path = await open({
      multiple: false,
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    });
    if (typeof path === 'string') {
      const attachment = await call<{ id: string }>('attachment_import', { path });
      editor
        ?.chain()
        .focus()
        .insertContent(attachmentImageNode({ attachmentId: attachment.id }))
        .run();
    }
  }
  async function showHistory() {
    await flush();
    setRevisions(
      await db.select('official.notes', 'revisions', {
        where: { document_id: note.id },
        orderBy: 'created_at',
        descending: true,
        limit: 50,
      }),
    );
    setHistoryOpen(true);
  }
  return (
    <section className="editor-pane" aria-busy={actionBusy} inert={actionBusy}>
      <div className="editor-meta">
        <FileText size={13} />
        <span>笔记</span>
        <span style={{ marginLeft: 'auto' }}>{saveState}</span>
        <Button
          variant="ghost"
          aria-label="收藏笔记"
          onClick={async () => {
            await updateMetadata({ favorite: number(note, 'favorite') ? 0 : 1 });
          }}
        >
          <Star
            size={15}
            fill={number(note, 'favorite') ? '#d5b66f' : 'none'}
            color={number(note, 'favorite') ? '#b99342' : undefined}
          />
        </Button>
        <Button variant="ghost" aria-label="版本历史" onClick={() => runAction(showHistory)}>
          <History size={15} />
        </Button>
        <Button variant="ghost" aria-label="导出笔记" onClick={() => runAction(exportMarkdown)}>
          <Download size={15} />
        </Button>
        <Button
          variant="ghost"
          aria-label="删除笔记"
          onClick={() => runAction(() => remove(trash))}
        >
          <Trash2 size={15} />
        </Button>
      </div>
      <input
        className="editor-title"
        aria-label="笔记标题"
        placeholder="未命名笔记"
        value={title}
        disabled={trash || actionBusy}
        onChange={(e) => {
          setTitle(e.target.value);
          titleRef.current = e.target.value;
          editRevision.current++;
          dirty.current = true;
          scheduleSave();
        }}
      />
      <div className="editor-meta">
        <select
          aria-label="文件夹"
          style={{ width: 140, minHeight: 28, padding: 5, fontSize: 10 }}
          value={text(note, 'folder_id')}
          onChange={async (e) => {
            await updateMetadata({ folder_id: e.target.value || null });
          }}
        >
          <option value="">未分类</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {text(f, 'name')}
            </option>
          ))}
        </select>
        <input
          aria-label="标签"
          placeholder="标签，用逗号分隔"
          value={tags}
          disabled={trash || actionBusy}
          style={{ background: 'transparent', border: 0, fontSize: 10, color: 'var(--muted)' }}
          onChange={(e) => {
            setTags(e.target.value);
            snapshot.current = { ...snapshot.current, tags: parseTags(e.target.value) };
            editRevision.current++;
            dirty.current = true;
            scheduleSave();
          }}
        />
      </div>
      {trash ? (
        <Button
          onClick={() =>
            runAction(async () => {
              await call('database_request', {
                pluginId: 'official.notes',
                operation: 'restore',
                payload: { table: 'documents', where: { id: note.id } },
              });
              await client.invalidateQueries({ queryKey: ['records'] });
              onDeleted();
            })
          }
        >
          从回收站恢复
        </Button>
      ) : (
        <div className="editor-toolbar">
          <Button
            variant="ghost"
            aria-label="粗体"
            onClick={() => editor?.chain().focus().toggleBold().run()}
          >
            <Bold size={14} />
          </Button>
          <Button
            variant="ghost"
            aria-label="斜体"
            onClick={() => editor?.chain().focus().toggleItalic().run()}
          >
            <Italic size={14} />
          </Button>
          <Button
            variant="ghost"
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            H2
          </Button>
          <Button
            variant="ghost"
            aria-label="列表"
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
          >
            <List size={14} />
          </Button>
          <Button
            variant="ghost"
            aria-label="任务列表"
            onClick={() => editor?.chain().focus().toggleTaskList().run()}
          >
            <ListChecks size={14} />
          </Button>
          <Button
            variant="ghost"
            aria-label="引用"
            onClick={() => editor?.chain().focus().toggleBlockquote().run()}
          >
            <Quote size={14} />
          </Button>
          <Button
            variant="ghost"
            aria-label="代码块"
            onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
          >
            <Code size={14} />
          </Button>
          <Button
            variant="ghost"
            aria-label="表格"
            onClick={() =>
              editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
            }
          >
            <Table size={14} />
          </Button>
          <Button variant="ghost" aria-label="链接" onClick={() => setLinkModal(true)}>
            <Link2 size={14} />
          </Button>
          <Button variant="ghost" aria-label="插入图片" onClick={() => runAction(importImage)}>
            <ImagePlus size={14} />
          </Button>
        </div>
      )}
      <>
        {conflict && (
          <div role="alert" className="query-error">
            <p>另一处已修改这篇笔记。本地内容已保留，自动保存已暂停。</p>
            <Button onClick={keepCopy}>另存本地副本</Button>
            <Button onClick={loadLatest}>载入最新版本</Button>
          </div>
        )}
        <div
          onClick={(event) => {
            const a = (event.target as HTMLElement).closest('a');
            const href = a?.getAttribute('href');
            if (href?.startsWith('/')) {
              event.preventDefault();
              navigate(href);
            } else if (href && /^https?:\/\//.test(href)) {
              event.preventDefault();
              void call('external_open', { url: href }).catch((e) => notify(e.message, 'error'));
            }
          }}
        >
          <EditorContent editor={editor} />
        </div>
      </>
      {!trash && (
        <NoteResources
          noteId={note.id}
          onInsert={(ref, href) => {
            editor
              ?.chain()
              .focus()
              .insertContent({
                type: 'text',
                text: ref.resourceType + ' 引用',
                marks: [{ type: 'link', attrs: { href } }],
              })
              .run();
          }}
        />
      )}
      <Dialog open={linkModal} onOpenChange={setLinkModal} title="添加链接">
        <Input
          value={url}
          placeholder="https://… 或 islune://资源引用"
          onChange={(e) => setUrl(e.target.value)}
        />
        <DialogFooter>
          <Button
            variant="primary"
            disabled={!/^(https?:\/\/|islune:\/\/)/.test(url)}
            onClick={() => {
              editor?.chain().focus().setLink({ href: url }).run();
              setLinkModal(false);
              setUrl('');
            }}
          >
            插入链接
          </Button>
        </DialogFooter>
      </Dialog>
      <Dialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        title="版本历史"
        description="恢复历史版本会保留当前版本。"
      >
        {revisions.length ? (
          revisions.map((r) => (
            <button
              className="record-card"
              key={r.id}
              onClick={() =>
                runAction(async () => {
                  const content = r.content ?? {};
                  editor?.commands.setContent(content as object);
                  setTitle(text(r, 'title', title));
                  titleRef.current = text(r, 'title', title);
                  dirty.current = true;
                  await flush();
                  setHistoryOpen(false);
                })
              }
            >
              <strong>{text(r, 'title', '历史版本')}</strong>
              <small>{text(r, 'created_at')}</small>
            </button>
          ))
        ) : (
          <Empty title="还没有历史版本" description="修改笔记后会自动保留版本。" />
        )}
      </Dialog>
    </section>
  );
}
