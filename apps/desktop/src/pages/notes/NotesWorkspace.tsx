import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { usePluginOptions } from '../plugins/plugin-management';
import { Link, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { open } from '@tauri-apps/plugin-dialog';
import { ArrowLeft, FileText, MoreHorizontal, PanelLeftOpen, Plus } from 'lucide-react';
import {
  AnimatedPageHeading,
  Button,
  Empty,
  IconButton,
  ScrollShadow,
  useReducedUiMotion,
} from '@islune/ui';
import { QueryError } from '../../components/QueryState';
import { useRecords } from '../../hooks/useRecords';
import { flushSave } from '../../services/autosave';
import { call, jsonArray, number, settings, text, type Row } from '../../services/core';
import { loadRecentNotes, recordRecentNote, type RecentNote } from '../../services/recent';
import { trashCountdown, trashRetentionDays } from '../../services/trash-retention';
import { useAppStore } from '../../stores/app';
import { NoteEditor } from './Notes';
import { NoteBodySkeleton } from './NoteBodySkeleton';
import { NoteBreadcrumb, type NoteBreadcrumbFolder } from './NoteBreadcrumb';
import { NoteLibraryMenu } from './NoteLibraryMenu';
import { NoteRowMotion } from './NoteRowMotion';
import { NotesSidebar, noteViews, type NoteView } from './NotesSidebar';
import { isLargeNote, noteBodyBatchThreshold, readNote, type NoteDocument } from './note-format';
import { animateNoteTransition, captureEditorTitle } from './note-open-motion';
import './notes.css';

const compactSidebarQuery = '(max-width: 800px)';
const notesSidebarMotionDuration = 240;
const notesSidebarWidthLimits = { min: 230, max: 440 };
const notesSidebarDefaultWidth = 270;
const notesSidebarWidthCacheKey = 'ui.notes.sidebarWidth';
function clampNotesSidebarWidth(value: number) {
  return Math.min(notesSidebarWidthLimits.max, Math.max(notesSidebarWidthLimits.min, value));
}
// The database read is asynchronous, so cache the last width for the first paint.
function readCachedNotesSidebarWidth() {
  try {
    const value = Number(window.localStorage.getItem(notesSidebarWidthCacheKey));
    return Number.isFinite(value) && value > 0 ? clampNotesSidebarWidth(value) : null;
  } catch {
    return null;
  }
}
type LibraryOrigin = { id: string; scrollTop: number };
type LibraryReturn = LibraryOrigin & {
  title: NonNullable<ReturnType<typeof captureEditorTitle>>;
};
function subscribeCompactSidebar(onChange: () => void) {
  const media = window.matchMedia(compactSidebarQuery);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function isCompactSidebar() {
  return window.matchMedia(compactSidebarQuery).matches;
}

function searchNotes(rows: Row[], search: string) {
  if (!search) return rows;
  return rows.filter((row) =>
    `${text(row, 'title')} ${text(row, 'plain_text')} ${jsonArray(row, 'tags').join(' ')}`
      .toLowerCase()
      .includes(search),
  );
}

export default function NotesWorkspace() {
  const [params, setParams] = useSearchParams();
  const options = usePluginOptions('official.notes');
  const [chosenFilter, setFilter] = useState<NoteView>();
  const preferred = options.defaultView;
  const filter: NoteView =
    chosenFilter ?? (preferred === 'recent' || preferred === 'favorites' ? preferred : 'all');
  const [trashNow, setTrashNow] = useState(Date.now);
  const [search, setSearch] = useState('');
  const [rowMenu, setRowMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const [group, setGroup] = useState('');
  const [recent, setRecent] = useState<RecentNote[]>([]);
  const [widthCache] = useState(readCachedNotesSidebarWidth);
  const [width, setWidth] = useState(widthCache ?? notesSidebarDefaultWidth);
  const [widthReady, setWidthReady] = useState(widthCache !== null);
  const [collapsed, setCollapsed] = useState(false);
  const [sidebarAnimating, setSidebarAnimating] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const compact = useSyncExternalStore(subscribeCompactSidebar, isCompactSidebar);
  const sidebarVisible = compact ? drawerOpen : !collapsed;
  const reduced = useReducedUiMotion();
  const sidebarId = useId();
  const applyWidth = useCallback((value: number) => {
    const next = clampNotesSidebarWidth(value);
    setWidth(next);
    try {
      window.localStorage.setItem(notesSidebarWidthCacheKey, String(next));
    } catch {
      /* The database copy still restores the width when storage is unavailable. */
    }
    return next;
  }, []);
  const sidebarMotion = useRef<number | undefined>(undefined);
  const animateSidebarToggle = useCallback((update: () => void) => {
    setSidebarAnimating(true);
    update();
    window.clearTimeout(sidebarMotion.current);
    sidebarMotion.current = window.setTimeout(
      () => setSidebarAnimating(false),
      notesSidebarMotionDuration,
    );
  }, []);
  useEffect(() => () => window.clearTimeout(sidebarMotion.current), []);
  const [live, setLive] = useState<{ id: string; content: NoteDocument } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const activeReveal = useRef<ReturnType<typeof animateNoteTransition>>(undefined);
  const openedFromList = useRef<LibraryOrigin | undefined>(undefined);
  const pendingReturn = useRef<LibraryReturn | undefined>(undefined);
  const addSlot = useRef<HTMLDivElement>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const notify = useAppStore((state) => state.notify);
  const client = useQueryClient();
  const activeNotes = useRecords('official.notes', 'documents', {
    orderBy: 'updated_at',
    descending: true,
  });
  const trashedNotes = useRecords(
    'official.notes',
    'documents',
    { orderBy: 'updated_at', descending: true, includeDeleted: true, deletedOnly: true },
    filter === 'trash',
  );
  const records = filter === 'trash' ? trashedNotes : activeNotes;
  const folders = useRecords('official.notes', 'folders');
  const noteId = params.get('id');
  const selected = records.rows.find((row) => row.id === noteId);
  const selectedId = selected?.id;
  const [opening, setOpening] = useState<{ id?: string; pending: boolean }>({ pending: false });
  let loadingBody = opening.pending;
  if (opening.id !== selectedId) {
    loadingBody = !!selected && isLargeNote(selected.content, text(selected, 'plain_text'));
    setOpening({ id: selectedId, pending: loadingBody });
    if (live) setLive(null);
  }
  const addOffscreen = !!selectedId || (records.isLoading && !!noteId);
  const previousId = useRef(selectedId);
  const cancelReveal = useCallback(() => {
    activeReveal.current?.dispose();
    activeReveal.current = undefined;
  }, []);
  useLayoutEffect(
    () => () => {
      cancelReveal();
      pendingReturn.current = undefined;
    },
    [cancelReveal],
  );
  useLayoutEffect(() => {
    cancelReveal();
    if (openedFromList.current?.id !== noteId) openedFromList.current = undefined;
    if (noteId && pendingReturn.current?.id !== noteId) pendingReturn.current = undefined;
  }, [cancelReveal, noteId]);
  useLayoutEffect(() => {
    if (reduced) cancelReveal();
  }, [cancelReveal, reduced]);
  useEffect(() => {
    if (filter !== 'trash') return;
    const update = () => setTrashNow(Date.now());
    update();
    const timer = window.setInterval(update, 60_000);
    window.document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      window.document.removeEventListener('visibilitychange', update);
    };
  }, [filter]);
  useLayoutEffect(() => {
    const returning = noteId ? undefined : pendingReturn.current;
    if (previousId.current === selectedId && !returning) return;
    previousId.current = selectedId;
    const pane = main.current;
    if (!pane) return;
    pendingReturn.current = undefined;
    pane.scrollTo({ top: returning?.scrollTop ?? 0, behavior: 'instant' });
    pane.focus({ preventScroll: true });
    if (!returning || reduced || !host.current) return;

    const row = pane.querySelector<HTMLElement>(
      `[data-motion-row="${CSS.escape(returning.id)}"] .notes-library-row`,
    );
    if (!row) return;
    const viewport = pane.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) {
      pane.scrollTop += bounds.top - viewport.top - (pane.clientHeight - bounds.height) / 2;
    }
    const reveal = animateNoteTransition(
      row,
      pane,
      host.current,
      returning.title.wrap,
      returning.title,
    );
    if (!reveal) return;
    activeReveal.current = reveal;
    void reveal.finished.then(
      () => {
        requestAnimationFrame(() => {
          if (activeReveal.current !== reveal) return;
          cancelReveal();
          row.focus({ preventScroll: true });
        });
      },
      () => {},
    );
  }, [cancelReveal, noteId, reduced, selectedId]);
  useEffect(() => {
    if (!loadingBody) return;
    let cancelled = false;
    let timer: number | undefined;
    let frame = requestAnimationFrame(() => {
      const animations =
        addSlot.current?.getAnimations().map((animation) => animation.finished) ?? [];
      void Promise.allSettled(animations).then(() => {
        if (cancelled) return;
        // Paint the loading view and let the page action finish before mounting Tiptap.
        frame = requestAnimationFrame(() => {
          timer = window.setTimeout(() => setOpening({ id: selectedId, pending: false }), 0);
        });
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [loadingBody, selectedId]);
  useEffect(() => {
    if (!compact) setDrawerOpen(false);
  }, [compact]);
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
        if (!active) return;
        if (typeof value === 'number') applyWidth(value);
        setWidthReady(true);
      })
      .catch(() => {
        if (active) setWidthReady(true);
      });
    return () => {
      active = false;
    };
  }, [applyWidth]);
  useEffect(() => {
    if (!selected) return;
    if (!text(selected, 'deleted_at')) setGroup(text(selected, 'folder_id'));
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
  const searchTerm = search.toLowerCase();
  const directoryRows = useMemo(
    () => searchNotes(activeNotes.rows, searchTerm),
    [activeNotes.rows, searchTerm],
  );
  const rows = useMemo(() => {
    if (filter === 'trash') return searchNotes(records.rows, searchTerm);
    if (filter === 'recent')
      return directoryRows.filter((row) => recent.some((item) => item.id === row.id));
    if (filter === 'favorites') return directoryRows.filter((row) => number(row, 'favorite'));
    return directoryRows;
  }, [directoryRows, records.rows, filter, recent, searchTerm]);
  const foldersById = useMemo(
    () => new Map(folders.rows.map((folder) => [folder.id, folder])),
    [folders.rows],
  );
  const selectedFolderId = selected ? text(selected, 'folder_id') : '';
  const folderPath = useMemo(() => {
    const path: NoteBreadcrumbFolder[] = [];
    const seen = new Set<string>();
    let folder = foldersById.get(selectedFolderId);
    while (folder && !seen.has(folder.id)) {
      seen.add(folder.id);
      path.push({ id: folder.id, name: text(folder, 'name') });
      folder = foldersById.get(text(folder, 'parent_id'));
    }
    return path.length ? path.reverse() : [{ id: '', name: '未分组' }];
  }, [foldersById, selectedFolderId]);
  const backToLibrary = useCallback(() => {
    if (pendingReturn.current) return;
    cancelReveal();
    const origin = openedFromList.current;
    const title = !reduced && main.current && captureEditorTitle(main.current);
    if (!origin || origin.id !== selectedId || !title) {
      setParams({});
      return;
    }
    const returning = { ...origin, title };
    pendingReturn.current = returning;
    // Measure the live list after autosave so edited notes can return to their new position.
    void flushSave(`notes.${origin.id}`)
      .catch(() => {})
      .then(() => {
        if (pendingReturn.current === returning) setParams({});
      });
  }, [cancelReveal, reduced, selectedId, setParams]);
  const onDocumentChange = useCallback(
    (id: string, content: NoteDocument) => setLive({ id, content }),
    [],
  );
  const storedDocument = useMemo<NoteDocument | null>(() => {
    try {
      return selectedId && !loadingBody ? readNote(selected?.content, selectedId) : null;
    } catch {
      /* The editor displays the format error without writing. */
      return null;
    }
  }, [selectedId, selected?.content, loadingBody]);
  const document =
    live && live.id === selectedId
      ? live.content
      : (storedDocument?.blocks.length ?? 0) < noteBodyBatchThreshold
        ? storedDocument
        : null;
  async function create() {
    cancelReveal();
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
      setDrawerOpen(false);
      setParams({ id: row.id });
    } catch {
      /* useRecords reports the error. */
    }
  }
  async function importMarkdown() {
    cancelReveal();
    pendingReturn.current = undefined;
    try {
      const path = await open({
        filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }],
        multiple: false,
      });
      if (typeof path !== 'string') return;
      const data = await call<{
        noteId: string;
        content: string;
        name: string;
        importedImages: number;
        warnings: string[];
      }>('note_import', { path });
      const row = await records.insert.mutateAsync({
        id: data.noteId,
        title: data.name.replace(/\.(md|markdown|txt)$/i, ''),
        content: { format: 'islune.note', blocks: [] },
        import_markdown: data.content,
        folder_id: group || null,
      });
      setFilter('all');
      setSearch('');
      setDrawerOpen(false);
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
  function closeSidebar() {
    if (compact) setDrawerOpen(false);
    else animateSidebarToggle(() => setCollapsed(true));
    requestAnimationFrame(() => sidebarToggle.current?.focus({ preventScroll: true }));
  }
  const afterSidebarJump = useCallback(() => {
    setDrawerOpen(false);
    requestAnimationFrame(() => main.current?.focus({ preventScroll: true }));
  }, []);
  const openSidebar = useMemo(
    () =>
      !sidebarVisible && (
        <Button
          ref={sidebarToggle}
          className="notes-open-sidebar"
          variant="ghost"
          aria-label="展开笔记侧栏"
          aria-controls={sidebarId}
          aria-expanded={false}
          onClick={() => {
            if (compact) setDrawerOpen(true);
            else animateSidebarToggle(() => setCollapsed(false));
            requestAnimationFrame(() =>
              host.current
                ?.querySelector<HTMLButtonElement>('.notes-close-sidebar')
                ?.focus({ preventScroll: true }),
            );
          }}
        >
          <PanelLeftOpen size={18} />
        </Button>
      ),
    [animateSidebarToggle, compact, sidebarId, sidebarVisible],
  );
  const editorNavigation = useMemo(
    () => (
      <div className="notes-editor-navigation">
        {openSidebar}
        <Button variant="ghost" aria-label="笔记列表" onClick={backToLibrary}>
          <ArrowLeft size={16} />
          <span>笔记列表</span>
        </Button>
      </div>
    ),
    [backToLibrary, openSidebar],
  );
  return (
    <div
      className={`notes-page notes-workspace ${sidebarVisible ? '' : 'sidebar-collapsed'}`}
      data-compact={compact || undefined}
      data-width-pending={widthReady ? undefined : ''}
      data-sidebar-animating={sidebarAnimating || undefined}
      style={{ '--notes-sidebar-width': `${width}px` } as React.CSSProperties}
      ref={host}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          (activeReveal.current || pendingReturn.current) &&
          !event.defaultPrevented
        ) {
          cancelReveal();
          pendingReturn.current = undefined;
          event.preventDefault();
          return;
        }
        if (
          compact &&
          drawerOpen &&
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          (event.target as HTMLElement).closest('.notes-sidebar') &&
          !(event.target as HTMLElement).closest('.is-dragging')
        ) {
          closeSidebar();
        }
      }}
    >
      {compact && (
        <button
          className="notes-sidebar-scrim"
          data-open={drawerOpen || undefined}
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          onClick={closeSidebar}
        />
      )}
      <NotesSidebar
        id={sidebarId}
        visible={sidebarVisible}
        reduced={reduced}
        rows={directoryRows}
        allRows={activeNotes.rows}
        folders={folders.rows}
        selected={selected}
        document={document}
        group={group}
        onGroup={setGroup}
        onSelect={(id) => {
          cancelReveal();
          openedFromList.current = undefined;
          pendingReturn.current = undefined;
          if (filter === 'trash') setFilter('all');
          if (compact && id === selectedId) closeSidebar();
          else setDrawerOpen(false);
          setParams({ id });
        }}
        onRefresh={() => client.invalidateQueries({ queryKey: ['records'] })}
        onLocate={() => setSearch('')}
        onClose={closeSidebar}
        onJump={compact ? afterSidebarJump : undefined}
        search={search}
        onSearch={(value) => {
          cancelReveal();
          pendingReturn.current = undefined;
          setSearch(value);
        }}
        filter={filter}
        onFilter={(value) => {
          if (value !== filter) {
            cancelReveal();
            pendingReturn.current = undefined;
          }
          setFilter(value);
          if (value === 'trash' || filter === 'trash') setParams({});
          if (compact) closeSidebar();
        }}
        onImport={() => void importMarkdown()}
      />
      <div
        className="notes-width-resizer"
        role="separator"
        tabIndex={0}
        aria-label="调整笔记侧栏宽度"
        aria-orientation="vertical"
        aria-valuemin={notesSidebarWidthLimits.min}
        aria-valuemax={notesSidebarWidthLimits.max}
        aria-valuenow={Math.round(width)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            const value = applyWidth(width + (event.key === 'ArrowRight' ? 10 : -10));
            void settings.set('ui.notes.sidebarWidth', value).catch(() => {});
          }
        }}
        onPointerDown={(event) => {
          const target = event.currentTarget;
          target.setPointerCapture(event.pointerId);
          let latest = width;
          const move = (event: PointerEvent) => {
            latest = applyWidth(event.clientX - host.current!.getBoundingClientRect().left);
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
      <ScrollShadow
        className="notes-main"
        ref={main}
        tabIndex={-1}
        inert={compact && drawerOpen}
        isEnabled={!!selected && !loadingBody}
      >
        <QueryError
          error={records.error || activeNotes.error || folders.error}
          retry={() => {
            void records.refetch();
            if (filter === 'trash') void activeNotes.refetch();
            void folders.refetch();
          }}
        />
        {loadingBody || (records.isLoading && noteId) ? (
          <section className="editor-pane notes-editor" aria-busy="true">
            <div className="notes-editor-topbar">
              {editorNavigation}
              {selected && (
                <NoteBreadcrumb
                  folders={folderPath}
                  title={text(selected, 'title') || '未命名笔记'}
                />
              )}
            </div>
            <h1 className="editor-title notes-static-title">
              {selected ? text(selected, 'title') || '未命名笔记' : '笔记'}
            </h1>
            <span className="sr-only" role="status">
              正在加载正文…
            </span>
            <NoteBodySkeleton />
          </section>
        ) : selected ? (
          <NoteEditor
            key={selected.id}
            note={selected}
            initialDocument={storedDocument}
            folders={folders.rows}
            folderPath={folderPath}
            trash={filter === 'trash'}
            onDocumentChange={onDocumentChange}
            navigation={editorNavigation}
          />
        ) : (
          <section className="notes-library" aria-labelledby="notes-library-title">
            <header className="notes-library-heading">
              {openSidebar}
              <AnimatedPageHeading
                id="notes-library-title"
                title={search.trim() ? '搜索结果' : noteViews[filter]}
              />
              {!records.isLoading && <span>{rows.length} 篇笔记</span>}
            </header>
            {filter === 'trash' && (
              <p className="notes-trash-policy">
                笔记移入回收站 {trashRetentionDays} 天后自动永久删除，可在到期前恢复。
              </p>
            )}
            {rows.length ? (
              <NoteRowMotion
                as="ul"
                className="notes-library-list"
                change={rows}
                enabled={!reduced}
              >
                {rows.map((row) => {
                  const preview = text(row, 'plain_text').slice(0, 240).replace(/\s+/g, ' ').trim();
                  const folderRecord = foldersById.get(text(row, 'folder_id'));
                  const folder = folderRecord && text(folderRecord, 'name');
                  const title = text(row, 'title') || '未命名笔记';
                  const countdown =
                    filter === 'trash'
                      ? trashCountdown(
                          text(row, 'deleted_at'),
                          trashNow,
                          undefined,
                          text(row, 'trash_expires_at'),
                        )
                      : null;
                  return (
                    <li key={row.id} className="notes-library-entry" data-motion-row={row.id}>
                      <Link
                        className="notes-library-row"
                        to={{ search: new URLSearchParams({ id: row.id }).toString() }}
                        onClick={(event) => {
                          if (
                            reduced ||
                            event.defaultPrevented ||
                            event.button !== 0 ||
                            event.altKey ||
                            event.ctrlKey ||
                            event.metaKey ||
                            event.shiftKey
                          )
                            return;
                          if (!main.current || !host.current) return;
                          cancelReveal();
                          const scrollTop = main.current.scrollTop;
                          const reveal = animateNoteTransition(
                            event.currentTarget,
                            main.current,
                            host.current,
                            filter === 'trash' ||
                              !!number(row, 'locked') ||
                              isLargeNote(row.content, text(row, 'plain_text')),
                          );
                          if (!reveal) return;
                          event.preventDefault();
                          activeReveal.current = reveal;
                          // Keep routing and editor work out of the reveal's frame budget.
                          void reveal.finished.then(
                            () => {
                              requestAnimationFrame(() => {
                                if (activeReveal.current !== reveal) return;
                                openedFromList.current = { id: row.id, scrollTop };
                                setParams({ id: row.id });
                              });
                            },
                            () => {},
                          );
                        }}
                      >
                        <FileText size={18} aria-hidden="true" />
                        <span className="notes-library-text">
                          <strong>{title}</strong>
                          {preview && <span className="notes-library-preview">{preview}</span>}
                        </span>
                        {folder && <span className="notes-library-folder">{folder}</span>}
                        {countdown && (
                          <span
                            className="notes-trash-countdown"
                            data-urgent={countdown.urgent || undefined}
                            title={
                              countdown.expiresAt
                                ? `将于 ${new Date(countdown.expiresAt).toLocaleString('zh-CN')} 永久删除`
                                : undefined
                            }
                          >
                            {countdown.label}
                          </span>
                        )}
                      </Link>
                      <Button
                        variant="ghost"
                        className="notes-library-more"
                        aria-label={`笔记操作：${title}`}
                        aria-haspopup="menu"
                        aria-expanded={rowMenu?.id === row.id}
                        onClick={(event) =>
                          setRowMenu(
                            rowMenu?.id === row.id
                              ? null
                              : { id: row.id, anchor: event.currentTarget },
                          )
                        }
                      >
                        <MoreHorizontal size={17} />
                      </Button>
                    </li>
                  );
                })}
              </NoteRowMotion>
            ) : (
              <Empty
                title={
                  records.isLoading
                    ? '正在读取笔记…'
                    : search.trim()
                      ? '未找到匹配的笔记'
                      : '暂无笔记'
                }
              />
            )}
          </section>
        )}
        <NoteLibraryMenu
          note={rowMenu && !selected ? rows.find((row) => row.id === rowMenu.id) : undefined}
          anchor={rowMenu?.anchor ?? null}
          onClose={() => setRowMenu(null)}
          folders={folders.rows}
          trash={filter === 'trash'}
        />
      </ScrollShadow>
      {filter !== 'trash' && (
        <div
          ref={addSlot}
          className="notes-add-slot"
          data-offscreen={addOffscreen || undefined}
          inert={addOffscreen || (compact && drawerOpen)}
        >
          <IconButton aria-label="新建笔记" title="新建笔记" onClick={() => void create()}>
            <Plus />
          </IconButton>
        </div>
      )}
    </div>
  );
}
