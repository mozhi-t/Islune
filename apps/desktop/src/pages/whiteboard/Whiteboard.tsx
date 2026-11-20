import { Select } from '@islune/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  Excalidraw,
  convertToExcalidrawElements,
  exportToBlob,
  exportToSvg,
  loadFromBlob,
  serializeAsJSON,
} from '@excalidraw/excalidraw';
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  Check,
  Expand,
  History,
  Link2,
  Plus,
  Save,
  Shapes,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Button, confirmDialog, Dialog, DialogFooter, Empty, Input, SearchField } from '@islune/ui';
import { PageHeader } from '../../components/PageHeader';
import { Loading, QueryError } from '../../components/QueryState';
import { usePluginOptions } from '../plugins/plugin-management';
import { useRecords } from '../../hooks/useRecords';
import { call, db, number, settings, text, type Row } from '../../services/core';
import { registerSave } from '../../services/autosave';
import { useAppStore } from '../../stores/app';
import '@excalidraw/excalidraw/index.css';
import './whiteboard.css';

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string;
  }
}
window.EXCALIDRAW_ASSET_PATH = '/excalidraw/';
const plugin = 'official.whiteboard';
const resourceOptions = [
  { provider: 'official.notes', resource: 'documents', label: '笔记', path: '/notes' },
  { provider: 'official.task-list', resource: 'tasks', label: '任务', path: '/task-list' },
  { provider: 'official.fragments', resource: 'items', label: '碎片笔记', path: '/fragments' },
];
interface FileReference {
  id: string;
  mimeType: string;
  created: number;
  lastRetrieved?: number;
  attachmentId?: string;
  dataURL?: string;
}
interface CanvasSnapshot {
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
}
interface BoardDraft {
  title: string;
  elements: readonly ExcalidrawElement[];
  app_state: Partial<AppState>;
  files: Record<string, FileReference>;
  baseVersion: number;
  savedAt: string;
}
const conflictMessage = '数据已在另一处更新，请另存/重开比较';
const draftKey = (id: string) => `draft.whiteboard.${id}`;
const filename = (name: string) =>
  name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120) || '白板';
function storedState(state: AppState): Partial<AppState> {
  return {
    viewBackgroundColor: state.viewBackgroundColor,
    scrollX: state.scrollX,
    scrollY: state.scrollY,
    zoom: state.zoom,
    gridSize: state.gridSize,
    gridModeEnabled: state.gridModeEnabled,
    currentItemStrokeColor: state.currentItemStrokeColor,
    currentItemBackgroundColor: state.currentItemBackgroundColor,
    currentItemFillStyle: state.currentItemFillStyle,
    currentItemFontFamily: state.currentItemFontFamily,
    currentItemFontSize: state.currentItemFontSize,
  };
}
const service = <T,>(operation: string, payload: Record<string, unknown>) =>
  call<T>('service_request', { pluginId: plugin, operation, payload });

export default function Whiteboard() {
  const options = usePluginOptions(plugin);
  const orderBy =
    options.sort === 'title' ? 'title' : options.sort === 'created' ? 'created_at' : 'updated_at';
  const records = useRecords(plugin, 'boards', { orderBy, descending: orderBy !== 'title' });
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const [chosenFavoriteOnly, setFavoriteOnly] = useState<boolean>();
  const favoriteOnly = chosenFavoriteOnly ?? options.defaultFilter === 'favorites';
  const [generation, setGeneration] = useState(0);
  const notify = useAppStore((s) => s.notify);
  const selected = records.rows.find((row) => row.id === params.get('id'));
  async function create() {
    try {
      const row = await records.insert.mutateAsync({
        title: '未命名白板',
        elements: [],
        app_state: { gridModeEnabled: options.newGrid === true },
        files: {},
      });
      setParams({ id: row.id });
    } catch {
      /* mutation reports errors */
    }
  }
  const rows = records.rows.filter(
    (row) =>
      (!favoriteOnly || number(row, 'favorite')) &&
      text(row, 'title').toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  if (selected)
    return (
      <BoardEditor
        key={`${selected.id}:${generation}`}
        board={selected}
        exportBackground={options.exportBackground !== false}
        pngScale={Number(options.pngScale ?? 1)}
        onBack={() => setParams({})}
        onReload={async () => {
          await records.refetch();
          setGeneration((value) => value + 1);
        }}
      />
    );
  return (
    <div className="whiteboard-page">
      <PageHeader
        title="白板"
        actions={
          <Button variant="primary" onClick={() => void create()}>
            <Plus size={16} /> 新建白板
          </Button>
        }
      />
      <QueryError error={records.error} retry={records.refetch} />
      <div className="whiteboard-list-tools">
        <SearchField aria-label="搜索白板" value={search} onChange={setSearch}>
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder="搜索白板…" />
            <SearchField.ClearButton aria-label="清空搜索" />
          </SearchField.Group>
        </SearchField>
        <Button
          variant={favoriteOnly ? 'primary' : 'default'}
          onClick={() => setFavoriteOnly(!favoriteOnly)}
        >
          <Star size={14} /> 收藏
        </Button>
      </div>
      {records.isLoading ? (
        <Loading />
      ) : !rows.length ? (
        <Empty
          title="一张白板，无限可能"
          description="绘图、整理思路，或将笔记、任务与想法放在同一张画布上。"
          action={<Button onClick={() => void create()}>创建第一张白板</Button>}
        />
      ) : (
        <div className="whiteboard-gallery">
          {rows.map((row) => (
            <article key={row.id} className="whiteboard-card">
              <Button
                variant="ghost"
                className="whiteboard-card-open"
                onClick={() => setParams({ id: row.id })}
              >
                <div className="whiteboard-card-preview">
                  <Shapes size={38} strokeWidth={1} />
                  <span>
                    {Array.isArray(row.elements)
                      ? row.elements.filter(
                          (element) => !(element as { isDeleted?: boolean }).isDeleted,
                        ).length
                      : 0}{' '}
                    个元素
                  </span>
                </div>
                <strong>{text(row, 'title', '未命名白板')}</strong>
                <small>{text(row, 'updated_at').slice(0, 10)} 更新</small>
              </Button>
              <div className="whiteboard-card-actions">
                <Button
                  variant="ghost"
                  aria-label={number(row, 'favorite') ? '取消收藏' : '收藏'}
                  onClick={() =>
                    records.update.mutate({
                      id: row.id,
                      values: { favorite: number(row, 'favorite') ? 0 : 1 },
                    })
                  }
                >
                  <Star size={15} fill={number(row, 'favorite') ? 'currentColor' : 'none'} />
                </Button>
                <Button
                  variant="ghost"
                  aria-label="删除白板"
                  onClick={async () => {
                    const id = row.id;
                    if (
                      await confirmDialog({
                        title: '删除白板？',
                        description: '将这张白板移入回收站？',
                        confirmLabel: '移入回收站',
                        variant: 'danger',
                      })
                    )
                      records.remove.mutate(id);
                  }}
                >
                  <Trash2 size={15} />
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function BoardEditor({
  board,
  exportBackground,
  pngScale,
  onBack,
  onReload,
}: {
  board: Row;
  exportBackground: boolean;
  pngScale: number;
  onBack: () => void;
  onReload: () => Promise<void>;
}) {
  const notify = useAppStore((s) => s.notify);
  const theme = useAppStore((s) => s.theme);
  const client = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState(text(board, 'title'));
  const [status, setStatus] = useState('已保存');
  const [error, setError] = useState('');
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<Row[]>([]);
  const [resourceOpen, setResourceOpen] = useState(false);
  const [resourceKind, setResourceKind] = useState(0);
  const [resources, setResources] = useState<Row[]>([]);
  const [resourceSearch, setResourceSearch] = useState('');
  const [resourceBusy, setResourceBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [draftSaved, setDraftSaved] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);
  const [compareBusy, setCompareBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [comparison, setComparison] = useState<{
    local?: string;
    remote?: string;
    remoteTitle: string;
    remoteVersion: number;
  } | null>(null);
  const titleRef = useRef(title);
  const snapshot = useRef<CanvasSnapshot | null>(null);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saving = useRef<Promise<void> | null>(null);
  const revision = useRef(0);
  const initialSignature = useRef('');
  const versionRef = useRef(number(board, 'version', 1));
  const staleRef = useRef(false);
  const initialized = useRef(false);
  const editorMounted = useRef(false);
  useEffect(() => {
    editorMounted.current = true;
    return () => {
      editorMounted.current = false;
    };
  }, []);
  const draftRevision = useRef(-1);
  const draftQueue = useRef<Promise<void>>(Promise.resolve());
  const fileCache = useRef(new Map<string, { attachmentId: string; dataURL: string }>());
  const persistedFiles = useRef<Record<string, FileReference>>(
    typeof board.files === 'object' && board.files
      ? (board.files as Record<string, FileReference>)
      : {},
  );
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['records'] });
    void client.invalidateQueries({ queryKey: ['search'] });
  };
  const persistFiles = useCallback(async (scene: CanvasSnapshot) => {
    const files: Record<string, FileReference> = {};
    const usedFiles = new Set(
      scene.elements
        .filter((element) => !element.isDeleted && element.type === 'image')
        .map((element) => (element as ExcalidrawElement & { fileId?: string }).fileId),
    );
    for (const id of usedFiles) {
      if (id && persistedFiles.current[id]) files[id] = persistedFiles.current[id];
    }
    for (const [id, file] of Object.entries(scene.files)) {
      if (!usedFiles.has(id)) continue;
      let cached = fileCache.current.get(id);
      if (!cached || cached.dataURL !== file.dataURL) {
        const result = await service<{ id: string }>('attachments.create', {
          name: `${id}.image`,
          dataUrl: file.dataURL,
        });
        cached = { attachmentId: result.id, dataURL: file.dataURL };
        fileCache.current.set(id, cached);
      }
      files[id] = {
        id,
        mimeType: file.mimeType,
        created: file.created,
        lastRetrieved: file.lastRetrieved,
        attachmentId: cached.attachmentId,
      };
    }
    return files;
  }, []);
  const persistDraft = useCallback(async () => {
    // Serialize drafts so an older attachment upload cannot replace newer edits.
    const pending = draftQueue.current
      .catch(() => {})
      .then(async () => {
        while (dirty.current && snapshot.current && draftRevision.current !== revision.current) {
          const scene = snapshot.current;
          const localRevision = revision.current;
          const name = titleRef.current;
          const files = await persistFiles(scene);
          await settings.set(draftKey(board.id), {
            title: name,
            elements: scene.elements,
            app_state: scene.appState,
            files,
            baseVersion: versionRef.current,
            savedAt: new Date().toISOString(),
          } satisfies BoardDraft);
          persistedFiles.current = files;
          draftRevision.current = localRevision;
          setDraftSaved(localRevision === revision.current);
        }
      });
    draftQueue.current = pending;
    await pending;
  }, [board.id, persistFiles]);
  const markStale = useCallback(() => {
    staleRef.current = true;
    setStale(true);
    if (timer.current) clearTimeout(timer.current);
    setStatus(dirty.current ? '存在未合并更改' : '有新版本');
    setError(conflictMessage);
    if (dirty.current)
      void persistDraft().catch((failure) => {
        setDraftSaved(false);
        setError(`${conflictMessage}。草稿保存失败：${(failure as Error).message}`);
      });
  }, [persistDraft]);
  const initialData = useMemo<Promise<ExcalidrawInitialDataState>>(async () => {
    let draft: BoardDraft | null = null;
    try {
      draft = await settings.get<BoardDraft>(draftKey(board.id));
    } catch (failure) {
      setError(`本地草稿读取失败：${(failure as Error).message}`);
    }
    if (
      draft &&
      Array.isArray(draft.elements) &&
      Number.isInteger(draft.baseVersion) &&
      draft.baseVersion >= 1
    ) {
      titleRef.current = draft.title;
      setTitle(draft.title);
      versionRef.current = draft.baseVersion;
      dirty.current = true;
      staleRef.current = true;
      setStale(true);
      setDraftSaved(true);
      draftRevision.current = revision.current;
      setStatus('已恢复本地草稿');
      setError(conflictMessage);
    } else draft = null;
    const source = draft?.files ?? persistedFiles.current;
    persistedFiles.current = source;
    const files: Record<string, unknown> = {};
    for (const [id, file] of Object.entries(source)) {
      if (file.attachmentId) {
        try {
          const attachment = await service<{ dataUrl: string }>('attachments.read', {
            id: file.attachmentId,
          });
          files[id] = { ...file, dataURL: attachment.dataUrl };
          fileCache.current.set(id, {
            attachmentId: file.attachmentId,
            dataURL: attachment.dataUrl,
          });
        } catch {
          setError('部分图片暂时不可用，附件引用已保留。请完成同步后重新打开白板。');
        }
      } else if (file.dataURL) files[id] = file;
    }
    initialized.current = true;
    setReady(true);
    return {
      elements: (draft?.elements ??
        (Array.isArray(board.elements) ? board.elements : [])) as ExcalidrawElement[],
      appState: {
        ...(draft?.app_state ?? (board.app_state as Partial<AppState>) ?? {}),
        collaborators: new Map(),
      },
      files: files as BinaryFiles,
      scrollToContent: true,
    };
  }, [board.id]);
  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    while (saving.current) await saving.current;
    if (!dirty.current || !snapshot.current) return;
    if (staleRef.current) {
      await persistDraft();
      throw Object.assign(new Error(conflictMessage), { code: 'VERSION_CONFLICT' });
    }
    const savingRevision = revision.current;
    const scene = snapshot.current;
    const name = titleRef.current;
    setStatus('保存中…');
    setError('');
    const work = async () => {
      const files = await persistFiles(scene);
      // The token stays tied to the opened scene, never to a newer query result.
      const saved = await db.update(
        plugin,
        'boards',
        board.id,
        {
          title: name.trim() || '未命名白板',
          elements: scene.elements,
          app_state: scene.appState,
          files,
        },
        versionRef.current,
      );
      versionRef.current = number(saved, 'version', versionRef.current + 1);
      persistedFiles.current = files;
      if (savingRevision === revision.current) {
        dirty.current = false;
        setStatus('已保存');
      } else setStatus('有未保存更改');
      refresh();
    };
    const pending = work();
    saving.current = pending;
    try {
      await pending;
    } catch (failure) {
      if ((failure as { code?: string }).code === 'VERSION_CONFLICT') {
        markStale();
        await persistDraft();
      } else {
        const message = (failure as Error).message;
        setStatus('保存失败');
        setError(message);
        notify(message, 'error');
      }
      throw failure;
    } finally {
      saving.current = null;
    }
  }, [board.id, client, notify, markStale, persistDraft, persistFiles]);
  useEffect(() => {
    if (number(board, 'version', 1) !== versionRef.current) markStale();
  }, [board.version, markStale]);
  useEffect(() => {
    let detached = false;
    let unregister = () => {};
    const preserve = async () => {
      // This callback reads snapshots, not the Excalidraw API, and remains valid
      // after unmount. A durable conflict draft is sufficient for exit/backup.
      try {
        await flush();
      } catch {
        await persistDraft();
      }
      if (detached) unregister();
    };
    unregister = registerSave(`whiteboard:${board.id}`, preserve);
    return () => {
      detached = true;
      if (timer.current) clearTimeout(timer.current);
      void preserve().catch(() => {});
    };
  }, [board.id, flush, persistDraft]);
  function changed(elements: readonly ExcalidrawElement[], state: AppState, files: BinaryFiles) {
    if (!initialized.current || state.isLoading) return;
    const next: CanvasSnapshot = { elements, appState: storedState(state), files };
    snapshot.current = next;
    const signature = JSON.stringify([
      elements.map((element) => [element.id, element.version, element.isDeleted]),
      next.appState,
      Object.keys(files),
    ]);
    if (!initialSignature.current) {
      initialSignature.current = signature;
      return;
    }
    if (signature === initialSignature.current) return;
    initialSignature.current = signature;
    revision.current++;
    dirty.current = true;
    setDraftSaved(false);
    setStatus(staleRef.current ? '存在未合并更改' : '有未保存更改');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void (staleRef.current ? persistDraft() : flush()).catch(() => {});
    }, 1000);
  }
  function rename(value: string) {
    setTitle(value);
    titleRef.current = value;
    dirty.current = true;
    revision.current++;
    setDraftSaved(false);
    setStatus(staleRef.current ? '存在未合并更改' : '有未保存更改');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void (staleRef.current ? persistDraft() : flush()).catch(() => {});
    }, 600);
  }
  async function saveCopy(openLatest = false) {
    if (!snapshot.current || copyBusy) return;
    setCopyBusy(true);
    try {
      if (saving.current) await saving.current.catch(() => {});
      await persistDraft();
      const scene = snapshot.current;
      const savedRevision = revision.current;
      const name = titleRef.current;
      const files = await persistFiles(scene);
      const copy = await db.insert(plugin, 'boards', {
        title: `${name.trim() || '未命名白板'}（本地副本）`,
        elements: scene.elements,
        app_state: scene.appState,
        files,
      });
      // Resource links live in the canvas as well; index them for the copied board.
      for (const element of scene.elements) {
        if (element.isDeleted) continue;
        const ref = element.customData?.resourceRef as
          { pluginId?: string; resourceType?: string; resourceId?: string } | undefined;
        if (ref?.pluginId && ref.resourceType && ref.resourceId)
          await db.insert(plugin, 'resources', {
            board_id: copy.id,
            element_id: element.id,
            plugin_id: ref.pluginId,
            resource_type: ref.resourceType,
            resource_id: ref.resourceId,
          });
      }
      client.setQueriesData<Row[]>({ queryKey: ['records', plugin, 'boards'] }, (rows) => [
        copy,
        ...(rows ?? []).filter((row) => row.id !== copy.id),
      ]);
      refresh();
      if (savedRevision !== revision.current) {
        notify('已保存副本；画布又有新编辑，请再次另存以保留最新内容。');
        return;
      }
      const clear = draftQueue.current
        .catch(() => {})
        .then(async () => {
          if (revision.current !== savedRevision) return false;
          await settings.set(draftKey(board.id), null);
          if (revision.current !== savedRevision) {
            draftRevision.current = -1;
            return false;
          }
          dirty.current = false;
          staleRef.current = false;
          return true;
        });
      draftQueue.current = clear.then(() => {});
      if (!(await clear)) {
        await persistDraft();
        notify('已保存副本，新的编辑继续保留在本地草稿中。');
        return;
      }
      notify('本地画布已另存为副本');
      if (openLatest) await onReload();
      else navigate(`/whiteboard?id=${encodeURIComponent(copy.id)}`, { replace: true });
    } catch (failure) {
      setError(`${conflictMessage}。另存失败：${(failure as Error).message}`);
      notify((failure as Error).message, 'error');
    } finally {
      setCopyBusy(false);
    }
  }
  async function reopenLatest() {
    if (dirty.current) {
      await saveCopy(true);
      return;
    }
    try {
      await onReload();
    } catch (failure) {
      notify((failure as Error).message, 'error');
    }
  }
  async function compareVersions() {
    setCompareBusy(true);
    try {
      if (dirty.current) await persistDraft();
      const remote = (await db.select(plugin, 'boards', { where: { id: board.id }, limit: 1 }))[0];
      if (!remote) throw new Error('原白板已删除。本地画布可继续另存为副本。');
      const files: BinaryFiles = {};
      for (const [id, file] of Object.entries(
        (remote.files ?? {}) as Record<string, FileReference>,
      )) {
        if (file.attachmentId) {
          try {
            const attachment = await service<{ dataUrl: string }>('attachments.read', {
              id: file.attachmentId,
            });
            files[id] = { ...file, dataURL: attachment.dataUrl } as BinaryFiles[string];
          } catch {
            /* Keep the comparison usable when an attachment is not available yet. */
          }
        } else if (file.dataURL) files[id] = file as BinaryFiles[string];
      }
      const preview = async (
        elements: readonly ExcalidrawElement[],
        appState: Partial<AppState>,
        assets: BinaryFiles,
      ) => {
        if (!elements.some((element) => !element.isDeleted)) return undefined;
        const svg = await exportToSvg({ elements, appState, files: assets });
        return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.outerHTML)}`;
      };
      const local = snapshot.current;
      const previews = await Promise.all([
        local ? preview(local.elements, local.appState, local.files) : undefined,
        preview(
          (remote.elements ?? []) as ExcalidrawElement[],
          (remote.app_state as Partial<AppState>) ?? {},
          files,
        ),
      ]);
      setComparison({
        local: previews[0],
        remote: previews[1],
        remoteTitle: text(remote, 'title'),
        remoteVersion: number(remote, 'version', 1),
      });
    } catch (failure) {
      notify((failure as Error).message, 'error');
    } finally {
      setCompareBusy(false);
    }
  }
  async function exportScene(kind: 'json' | 'svg' | 'png') {
    if (!api) return;
    setExportBusy(true);
    try {
      if (staleRef.current) await persistDraft();
      else await flush();
      const elements = api.getSceneElements();
      const appState = api.getAppState();
      const files = api.getFiles();
      const extension = kind === 'json' ? 'excalidraw' : kind;
      const path = await save({
        defaultPath: `${filename(title)}.${extension}`,
        filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
      });
      if (!path) return;
      if (kind === 'json')
        await call('file_export', {
          path,
          content: serializeAsJSON(elements, appState, files, 'local'),
        });
      else if (kind === 'svg') {
        const svg = await exportToSvg({
          elements,
          appState: { ...appState, exportBackground },
          files,
        });
        await call('file_export', { path, content: new XMLSerializer().serializeToString(svg) });
      } else {
        const blob = await exportToBlob({
          elements,
          appState: { ...appState, exportBackground },
          files,
          mimeType: 'image/png',
          getDimensions: (width: number, height: number) => ({
            width: Math.ceil(width * pngScale),
            height: Math.ceil(height * pngScale),
            scale: pngScale,
          }),
        });
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        await call('file_export', { path, base64: dataUrl.split(',')[1] });
      }
      notify('白板已导出');
    } catch (failure) {
      notify((failure as Error).message, 'error');
    } finally {
      setExportBusy(false);
    }
  }
  async function importScene() {
    const targetApi = api;
    if (!targetApi) return;
    try {
      await flush();
      const path = await open({
        multiple: false,
        filters: [{ name: 'Excalidraw', extensions: ['excalidraw', 'json'] }],
      });
      if (typeof path !== 'string') return;
      const imported = await call<{ content: string }>('file_import', { path });
      if (imported.content.length > 25 * 1024 * 1024) throw new Error('导入文件超过 25 MiB');
      const scene = await loadFromBlob(
        new Blob([imported.content], { type: 'application/json' }),
        null,
        null,
      );
      if (
        !(await confirmDialog({
          title: '替换当前白板？',
          description: '将导入内容替换到当前白板，原内容会保留在历史版本中。',
          confirmLabel: '导入并替换',
        })) ||
        !editorMounted.current
      )
        return;
      targetApi.updateScene({ elements: scene.elements, appState: scene.appState });
      if (scene.files) targetApi.addFiles(Object.values(scene.files));
      targetApi.scrollToContent();
      notify('已导入，正在保存');
    } catch (failure) {
      notify((failure as Error).message, 'error');
    }
  }
  async function showHistory() {
    try {
      await flush();
      const rows = await db.select(plugin, 'revisions', {
        where: { board_id: board.id },
        orderBy: 'created_at',
        descending: true,
        limit: 200,
      });
      setHistory(rows);
      setHistoryOpen(true);
    } catch (failure) {
      notify((failure as Error).message, 'error');
    }
  }
  async function restoreRevision(row: Row) {
    const targetApi = api;
    const targetRevision = { ...row };
    if (
      !targetApi ||
      !(await confirmDialog({
        title: '恢复这个版本？',
        description: '当前内容会先保存为新历史版本，之后仍可恢复。',
        confirmLabel: '恢复版本',
      })) ||
      !editorMounted.current
    )
      return;
    try {
      await flush();
      const source = (targetRevision.files as Record<string, FileReference>) ?? {};
      const files: BinaryFiles = {};
      for (const [id, file] of Object.entries(source)) {
        if (file.attachmentId) {
          const attachment = await service<{ dataUrl: string }>('attachments.read', {
            id: file.attachmentId,
          });
          files[id] = { ...file, dataURL: attachment.dataUrl } as BinaryFiles[string];
          fileCache.current.set(id, {
            attachmentId: file.attachmentId,
            dataURL: attachment.dataUrl,
          });
        } else if (file.dataURL) files[id] = file as BinaryFiles[string];
      }
      if (!editorMounted.current) return;
      targetApi.updateScene({
        elements: targetRevision.elements as ExcalidrawElement[],
        appState: {
          ...targetApi.getAppState(),
          ...(targetRevision.app_state as Partial<AppState>),
        },
      });
      targetApi.addFiles(Object.values(files));
      setHistoryOpen(false);
    } catch (failure) {
      notify((failure as Error).message, 'error');
    }
  }
  async function loadResources(index: number) {
    setResourceKind(index);
    setResourceBusy(true);
    setResources([]);
    try {
      const option = resourceOptions[index];
      const rows = await call<Row[]>('database_request', {
        pluginId: plugin,
        operation: 'resources.query',
        payload: {
          provider: option.provider,
          resource: option.resource,
          action: 'read',
          limit: 200,
        },
      });
      setResources(rows);
    } catch (failure) {
      notify((failure as Error).message, 'error');
    } finally {
      setResourceBusy(false);
    }
  }
  async function addResource(row: Row) {
    if (!api) return;
    const option = resourceOptions[resourceKind];
    const state = api.getAppState();
    const x = -state.scrollX + state.width / 2 / state.zoom.value - 130;
    const y = -state.scrollY + state.height / 2 / state.zoom.value - 50;
    const card = convertToExcalidrawElements([
      {
        type: 'rectangle',
        x,
        y,
        width: 260,
        height: 100,
        strokeColor: '#6982ac',
        backgroundColor: '#eef3fa',
        fillStyle: 'solid',
        roundness: { type: 3 },
        link: `islune-resource://${option.provider}/${option.resource}/${encodeURIComponent(row.id)}`,
        label: {
          text: `${option.label} · ${text(row, 'title') || text(row, 'content').slice(0, 45) || '未命名'}`,
          fontSize: 17,
        },
        customData: {
          resourceRef: {
            pluginId: option.provider,
            resourceType: option.resource,
            resourceId: row.id,
          },
        },
      },
    ]);
    try {
      const rectangle = card.find((element) => element.type === 'rectangle');
      await db.insert(plugin, 'resources', {
        board_id: board.id,
        element_id: rectangle?.id || card[0].id,
        plugin_id: option.provider,
        resource_type: option.resource,
        resource_id: row.id,
      });
      api.updateScene({ elements: [...api.getSceneElements(), ...card] });
      setResourceOpen(false);
    } catch (failure) {
      notify((failure as Error).message, 'error');
    }
  }
  return (
    <div className="whiteboard-editor">
      <div className="whiteboard-editor-toolbar">
        <Button
          variant="ghost"
          onClick={() =>
            void (staleRef.current ? persistDraft() : flush()).then(onBack).catch(() => {})
          }
        >
          <X size={16} />
          <span>所有白板</span>
        </Button>
        <Input
          className="whiteboard-title"
          value={title}
          disabled={copyBusy || !ready}
          onChange={(e) => rename(e.target.value)}
          aria-label="白板名称"
        />
        <span className={`whiteboard-save-status ${error ? 'failed' : ''}`}>
          {status === '已保存' && <Check size={12} />} {status}
        </span>
        <div className="whiteboard-toolbar-actions">
          <Button
            variant="ghost"
            title="添加资源引用"
            disabled={stale}
            onClick={() => {
              setResourceOpen(true);
              void loadResources(0);
            }}
          >
            <Link2 size={15} />
          </Button>
          <Button
            variant="ghost"
            title="历史版本"
            disabled={stale}
            onClick={() => void showHistory()}
          >
            <History size={15} />
          </Button>
          <Button
            variant="ghost"
            title="导入白板"
            disabled={stale}
            onClick={() => void importScene()}
          >
            <Upload size={15} />
          </Button>
          <Select
            className="whiteboard-export"
            aria-label="导出格式"
            value=""
            disabled={exportBusy}
            onChange={(e) => {
              if (e.target.value) void exportScene(e.target.value as 'json' | 'svg' | 'png');
            }}
          >
            <option value="">导出…</option>
            <option value="json">Excalidraw 文件</option>
            <option value="svg">SVG 图片</option>
            <option value="png">PNG 图片</option>
          </Select>
          <Button title="缩放至全部内容" variant="ghost" onClick={() => api?.scrollToContent()}>
            <Expand size={15} />
          </Button>
          <Button disabled={stale} onClick={() => void flush().catch(() => {})}>
            <Save size={14} /> 保存
          </Button>
        </div>
      </div>
      {stale ? (
        <div className="whiteboard-conflict" role="alert">
          <div>
            <strong>{conflictMessage}</strong>
            <p>
              {dirty.current
                ? draftSaved
                  ? '本地草稿已保存，重新进入此白板可继续查看。'
                  : '当前画布保留在编辑器中，正在保存本地草稿。'
                : '当前画布保持打开时的内容，重新打开后可查看最新版本。'}
            </p>
            {error && error !== conflictMessage && <p>{error}</p>}
          </div>
          <div className="whiteboard-conflict-actions">
            <Button busy={copyBusy} onClick={() => void saveCopy()}>
              另存副本
            </Button>
            <Button busy={compareBusy} onClick={() => void compareVersions()}>
              比较版本
            </Button>
            <Button busy={copyBusy} onClick={() => void reopenLatest()}>
              {dirty.current ? '另存后打开最新' : '打开最新版本'}
            </Button>
          </div>
        </div>
      ) : (
        error && (
          <div className="error-panel" role="alert">
            {error}
            <Button onClick={() => void flush().catch(() => {})}>重试保存</Button>
          </div>
        )
      )}
      <div className="whiteboard-canvas">
        <Excalidraw
          excalidrawAPI={setApi}
          initialData={initialData}
          onChange={changed}
          viewModeEnabled={copyBusy}
          langCode="zh-CN"
          theme={
            theme === 'dark' ||
            (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
              ? 'dark'
              : 'light'
          }
          name={title}
          validateEmbeddable={false}
          onLinkOpen={(element, event) => {
            event.preventDefault();
            const link = element.link;
            if (!link) return;
            try {
              const url = new URL(link);
              const option = resourceOptions.find((resource) => resource.provider === url.hostname);
              const parts = url.pathname.split('/').filter(Boolean);
              if (
                url.protocol === 'islune-resource:' &&
                option &&
                parts.length === 2 &&
                parts[0] === option.resource
              )
                void flush()
                  .then(() =>
                    navigate(
                      `${option.path}?id=${encodeURIComponent(decodeURIComponent(parts[1]))}`,
                    ),
                  )
                  .catch(() => {});
              else notify('请复制外部链接，在浏览器中打开');
            } catch {
              notify('资源链接无效', 'error');
            }
          }}
        />
      </div>
      <Dialog
        open={comparison !== null}
        onOpenChange={(open) => {
          if (!open) setComparison(null);
        }}
        title="比较白板版本"
        description="左侧保留当前画布，右侧显示数据库中的最新内容。另存副本后再打开最新版本，可同时保留两份内容。"
      >
        <div className="whiteboard-comparison">
          <div>
            <strong>本地画布 · 基于版本 {versionRef.current}</strong>
            {comparison?.local ? (
              <img src={comparison.local} alt="当前本地白板内容" />
            ) : (
              <Empty title="空白画布" />
            )}
          </div>
          <div>
            <strong>
              {comparison?.remoteTitle} · 最新版本 {comparison?.remoteVersion}
            </strong>
            {comparison?.remote ? (
              <img src={comparison.remote} alt="数据库中的最新白板内容" />
            ) : (
              <Empty title="空白画布" />
            )}
          </div>
        </div>
        <DialogFooter>
          <Button onClick={() => void exportScene('json')}>导出本地画布</Button>
          <Button variant="primary" busy={copyBusy} onClick={() => void reopenLatest()}>
            {dirty.current ? '另存后打开最新' : '打开最新版本'}
          </Button>
        </DialogFooter>
      </Dialog>
      <Dialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        title="白板历史版本"
        description="每次保存会保留修改前的画布。恢复后仍可返回当前版本。"
      >
        <div className="whiteboard-history">
          {history.length ? (
            history.map((row) => (
              <div className="whiteboard-history-row" key={row.id}>
                <div>
                  <strong>版本 {number(row, 'board_version', 1)}</strong>
                  <small>{new Date(text(row, 'created_at')).toLocaleString('zh-CN')}</small>
                </div>
                <Button onClick={() => void restoreRevision(row)}>恢复</Button>
              </div>
            ))
          ) : (
            <Empty
              title="还没有历史版本"
              description="修改并保存白板后，之前的版本将显示在这里。"
            />
          )}
        </div>
        <DialogFooter>
          <Button onClick={() => setHistoryOpen(false)}>关闭</Button>
        </DialogFooter>
      </Dialog>
      <Dialog
        open={resourceOpen}
        onOpenChange={setResourceOpen}
        title="引用内容"
        description="引用保留原始资源的链接，点击画布中的卡片可返回来源。"
      >
        <div className="whiteboard-resource-tools">
          <Select
            className="input"
            value={resourceKind}
            onChange={(e) => void loadResources(Number(e.target.value))}
          >
            {resourceOptions.map((option, index) => (
              <option key={option.provider} value={index}>
                {option.label}
              </option>
            ))}
          </Select>
          <SearchField aria-label="搜索资源" value={resourceSearch} onChange={setResourceSearch}>
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input placeholder="搜索资源…" />
              <SearchField.ClearButton aria-label="清空搜索" />
            </SearchField.Group>
          </SearchField>
        </div>
        {resourceBusy ? (
          <Loading />
        ) : (
          <div className="whiteboard-resource-list">
            {resources
              .filter((row) =>
                `${text(row, 'title')} ${text(row, 'content')}`.includes(resourceSearch),
              )
              .map((row) => (
                <Button variant="ghost" key={row.id} onClick={() => void addResource(row)}>
                  <Link2 size={14} />
                  <span>{text(row, 'title') || text(row, 'content').slice(0, 80) || '未命名'}</span>
                  <Plus size={14} />
                </Button>
              ))}
            {!resources.length && (
              <Empty title="没有可引用的资源" description="请先启用对应插件并创建内容。" />
            )}
          </div>
        )}
        <DialogFooter>
          <Button onClick={() => setResourceOpen(false)}>关闭</Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
