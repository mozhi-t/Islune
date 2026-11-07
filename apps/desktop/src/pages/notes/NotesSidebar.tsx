import { Select } from '@islune/ui';
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragMoveEvent,
} from '@dnd-kit/core';
import {
  Bookmark,
  BookOpen,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FileText,
  FolderPlus,
  LocateFixed,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  Star,
  Trash2,
} from 'lucide-react';
import {
  Button,
  confirmDialog,
  Dialog,
  DialogFooter,
  FloatingMenu,
  FloatingMenuItem,
  FloatingMenuSeparator,
  Input,
  SearchField,
  SegmentedControl,
} from '@islune/ui';
import { NoteOutline } from './NoteOutline';
import { NotesTreeViewport } from './NotesTreeViewport';
import { db, number, settings, text, type Row } from '../../services/core';
import { flushAll } from '../../services/autosave';
import { useAppStore } from '../../stores/app';
import { blockText, noteBlocks, type NoteDocument } from './note-format';
import { exportMarkdownNote } from './export-note';
import { NoteTrashMenuItems } from './NoteTrashMenuItems';
import { NoteFileMenuItems } from './NoteFileMenuItems';
import { changeNoteTrash } from './note-trash';
import {
  descendantIds,
  flattenTree,
  noteTreeIndent,
  noteTreeRowHeight,
  projectTreeMove,
  sortTreeEntries,
  treeEntries,
  ungroupedId,
  type TreeEntry,
  type TreeProjection,
} from './note-tree';

interface Rename {
  key: string;
  value: string;
}

export const noteViews = {
  all: '全部笔记',
  recent: '最近访问',
  favorites: '收藏笔记',
  trash: '回收站',
};
export type NoteView = keyof typeof noteViews;
interface TreeRowActions {
  onRenameValue: (value: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onRename: (entry: TreeEntry) => void;
  onToggle: (id: string) => void;
  onSelect: (entry: TreeEntry) => void;
  onMenu: (entry: TreeEntry, anchor: HTMLElement) => void;
}
// Recycled navigation rows use native buttons; DndKit owns dragging and CSS owns focus/hover.
const TreeRow = memo(function TreeRow({
  entry,
  open,
  selected,
  group,
  locating,
  busy,
  rename,
  actions,
}: {
  entry: TreeEntry;
  open: boolean;
  selected: boolean;
  group: boolean;
  locating: boolean;
  busy: boolean;
  rename: Rename | null;
  actions: TreeRowActions;
}) {
  const { onRenameValue, onRenameCommit, onRenameCancel } = actions;
  const onRename = () => actions.onRename(entry);
  const onToggle = () => actions.onToggle(entry.id);
  const onSelect = () => actions.onSelect(entry);
  const editing = rename?.key === entry.key;
  const drag = useDraggable({
    id: entry.key,
    disabled: entry.kind === 'ungrouped' || editing || busy,
  });
  const drop = useDroppable({ id: entry.key });
  const setNodeRef = useCallback(
    (element: HTMLDivElement | null) => {
      drag.setNodeRef(element);
      drop.setNodeRef(element);
    },
    [drag.setNodeRef, drop.setNodeRef],
  );
  const input = useRef<HTMLInputElement>(null);
  const beforeDoubleClick = useRef(open);
  useEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    }
  }, [editing]);
  const folder = entry.kind !== 'note';
  return (
    <div className="notes-tree-slot">
      <div
        ref={setNodeRef}
        data-tree-key={entry.key}
        data-tree-depth={entry.depth}
        className={`notes-tree-row ${selected ? 'selected' : ''} ${locating ? 'is-located' : ''} ${drag.isDragging ? 'is-dragging' : ''}`}
        style={{ paddingInlineStart: 4 + entry.depth * noteTreeIndent }}
      >
        {folder ? (
          <button
            type="button"
            className="notes-tree-disclosure"
            aria-label={
              entry.kind === 'ungrouped'
                ? '展开或折叠未分组'
                : `${open ? '折叠' : '展开'}分组：${entry.name}`
            }
            aria-expanded={open}
            onClick={onToggle}
          >
            <ChevronRight size={14} />
          </button>
        ) : editing ? (
          <span className="notes-tree-disclosure-space" />
        ) : null}
        {editing ? (
          <Input
            ref={input}
            className="notes-inline-rename"
            aria-label={folder ? '重命名分组' : '重命名笔记'}
            value={rename.value}
            onChange={(event) => onRenameValue(event.target.value)}
            onBlur={onRenameCommit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                onRenameCommit();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onRenameCancel();
              }
            }}
          />
        ) : (
          <button
            type="button"
            ref={drag.setActivatorNodeRef}
            {...drag.attributes}
            {...drag.listeners}
            aria-disabled={undefined}
            className={`notes-tree-link ${group ? 'group-selected' : ''}`}
            aria-current={selected ? 'page' : undefined}
            aria-expanded={folder ? open : undefined}
            title={entry.name}
            onPointerDown={(event) => {
              drag.listeners?.onPointerDown?.(event);
            }}
            onMouseDown={(event) => {
              if (event.detail === 1) beforeDoubleClick.current = open;
            }}
            onClick={(event) => {
              if (event.detail > 1) return;
              if (folder) onToggle();
              else onSelect();
            }}
            onDoubleClick={(event) => {
              event.preventDefault();
              if (entry.kind === 'ungrouped') return;
              if (folder && open !== beforeDoubleClick.current) onToggle();
              onRename();
            }}
            onKeyDown={(event) => {
              if (event.key === 'F2' && entry.kind !== 'ungrouped') {
                event.preventDefault();
                onRename();
              } else drag.listeners?.onKeyDown?.(event);
            }}
          >
            {!folder && <FileText size={16} />}
            <span>{entry.name}</span>
            {entry.row && number(entry.row, 'favorite') ? <Star size={12} /> : null}
          </button>
        )}
        {entry.kind !== 'ungrouped' && !editing && (
          <button
            type="button"
            className="notes-tree-more"
            aria-label={`管理${folder ? '分组' : '笔记'}：${entry.name}`}
            onClick={(event) => actions.onMenu(entry, event.currentTarget)}
          >
            <MoreHorizontal size={15} />
          </button>
        )}
      </div>
    </div>
  );
});

export function NotesSidebar({
  id,
  visible: sidebarVisible,
  reduced,
  rows,
  allRows = rows,
  folders,
  selected,
  document,
  group,
  onGroup,
  onSelect,
  onRefresh,
  onLocate,
  onClose,
  onJump,
  search,
  onSearch,
  filter,
  onFilter,
  onImport,
}: {
  id: string;
  visible: boolean;
  reduced: boolean;
  rows: Row[];
  allRows?: Row[];
  folders: Row[];
  selected?: Row;
  document: NoteDocument | null;
  group: string;
  onGroup: (id: string) => void;
  onSelect: (id: string) => void;
  onRefresh: () => Promise<unknown>;
  onLocate: () => void;
  onClose: () => void;
  onJump?: () => void;
  search: string;
  onSearch: (value: string) => void;
  filter: NoteView;
  onFilter: (value: NoteView) => void;
  onImport: () => void;
}) {
  const [expanded, setExpanded] = useState<string[]>([ungroupedId]);
  const [searchCollapsed, setSearchCollapsed] = useState<string[]>([]);
  const [foldVersion, setFoldVersion] = useState(0);
  const [sidebarView, setSidebarView] = useState('directory');
  const panelId = useId();
  const [ratio, setRatio] = useState(65);
  const [busy, setBusy] = useState(false);
  const [rename, setRename] = useState<Rename | null>(null);
  const [menu, setMenu] = useState<{ entry: TreeEntry; anchor: HTMLElement } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [views, setViews] = useState<HTMLElement | null>(null);
  const [moving, setMoving] = useState<{ entry: TreeEntry; parent: string } | null>(null);
  const [locating, setLocating] = useState(false);
  const [active, setActive] = useState<TreeEntry | null>(null);
  const [projection, setProjection] = useState<TreeProjection | null>(null);
  const [optimistic, setOptimistic] = useState<TreeEntry[] | null>(null);
  const host = useRef<HTMLElement>(null);
  const initialized = useRef(false);
  const committing = useRef(false);
  const cancelled = useRef(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverParent = useRef<string | null>(null);
  const projectionRef = useRef<TreeProjection | null>(null);
  const notify = useAppStore((state) => state.notify);
  const client = useQueryClient();
  const directorySelection = selected && !text(selected, 'deleted_at') ? selected : undefined;
  const base = useMemo(() => treeEntries(folders, allRows), [folders, allRows]);
  const entries = optimistic ?? base;
  const folderIds = useMemo(() => [...folders.map((row) => row.id), ungroupedId], [folders]);
  const openFolders = useMemo(() => {
    if (!search) return new Set(expanded);
    const collapsed = new Set(searchCollapsed);
    return new Set(folderIds.filter((id) => !collapsed.has(id)));
  }, [expanded, folderIds, search, searchCollapsed]);
  const visible = useMemo(
    () => flattenTree(entries, openFolders, new Set(rows.map((row) => row.id))),
    [entries, openFolders, rows],
  );
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { delay: 320, tolerance: 6 } }),
    useSensor(KeyboardSensor, {
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter', 'Tab'] },
      coordinateGetter: (event, { currentCoordinates }) => {
        const delta = (
          {
            ArrowDown: [0, noteTreeRowHeight],
            ArrowUp: [0, -noteTreeRowHeight],
            ArrowLeft: [-noteTreeIndent, 0],
            ArrowRight: [noteTreeIndent, 0],
          } as Record<string, number[]>
        )[event.code];
        if (delta) {
          event.preventDefault();
          return { x: currentCoordinates.x + delta[0], y: currentCoordinates.y + delta[1] };
        }
        return undefined;
      },
    }),
  );
  useEffect(() => {
    let mounted = true;
    void settings
      .get<{ expanded?: string[]; ratio?: number; view?: string }>('ui.notes.sidebar')
      .then((value) => {
        if (!mounted) return;
        if (Array.isArray(value?.expanded)) setExpanded(value.expanded);
        if (typeof value?.ratio === 'number') setRatio(Math.min(80, Math.max(25, value.ratio)));
        if (value?.view === 'outline') setSidebarView('outline');
        initialized.current = true;
      })
      .catch(() => {
        initialized.current = true;
      });
    return () => {
      mounted = false;
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    };
  }, []);
  useEffect(() => {
    if (!initialized.current) return;
    const timer = setTimeout(
      () =>
        void settings
          .set('ui.notes.sidebar', { expanded, ratio, view: sidebarView })
          .catch(() => {}),
      300,
    );
    return () => clearTimeout(timer);
  }, [expanded, ratio, sidebarView]);
  const reveal = (id: string) => {
    const ancestors = [ungroupedId];
    const seen = new Set<string>();
    let current = id;
    while (current && !seen.has(current)) {
      seen.add(current);
      ancestors.push(current);
      current = text(folders.find((row) => row.id === current) ?? { id: current }, 'parent_id');
    }
    setExpanded((value) => [...new Set([...value, ...ancestors])]);
  };
  useEffect(() => {
    if (directorySelection) reveal(text(directorySelection, 'folder_id'));
  }, [directorySelection?.id]);
  useEffect(() => {
    if (!locating) return;
    host.current
      ?.querySelector<HTMLElement>('[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest' });
    const timer = setTimeout(() => setLocating(false), 800);
    return () => clearTimeout(timer);
  }, [locating, rows]);
  const toggle = (id: string) => {
    onGroup(id === ungroupedId ? '' : id);
    setFoldVersion((version) => version + 1);
    const setFolders = search ? setSearchCollapsed : setExpanded;
    setFolders((value) =>
      value.includes(id) ? value.filter((item) => item !== id) : [...value, id],
    );
  };
  const run = async (action: () => Promise<unknown>, refresh = true) => {
    setBusy(true);
    try {
      await action();
      if (refresh) await onRefresh();
      setMoving(null);
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const startRename = (entry: TreeEntry) => {
    if (entry.kind === 'note' && number(entry.row!, 'locked')) {
      notify('请先解锁笔记再重命名');
      return;
    }
    cancelled.current = false;
    setMenuOpen(false);
    setRename({ key: entry.key, value: entry.name });
  };
  const commitRename = () => {
    if (!rename || committing.current || cancelled.current) return;
    const entry = entries.find((item) => item.key === rename.key);
    if (!entry) {
      setRename(null);
      return;
    }
    const value = rename.value.trim();
    if (!value) {
      cancelled.current = true;
      setRename(null);
      return;
    }
    committing.current = true;
    setRename(null);
    void run(async () => {
      try {
        await flushAll();
        await db.update(
          'official.notes',
          entry.kind === 'folder' ? 'folders' : 'documents',
          entry.id,
          { [entry.kind === 'folder' ? 'name' : 'title']: value },
        );
      } finally {
        committing.current = false;
      }
    });
  };
  const createGroup = (parent = group) =>
    void run(async () => {
      const names = new Set(
        folders.filter((row) => text(row, 'parent_id') === parent).map((row) => text(row, 'name')),
      );
      let name = '新建分组';
      for (let i = 2; names.has(name); i++) name = `新建分组 (${i})`;
      const siblings = entries.filter((entry) => entry.parent === (parent || null) && entry.row);
      const order =
        Math.max(0, ...siblings.map((entry) => number(entry.row!, 'sort_order'))) + 1024;
      const row = await db.insert('official.notes', 'folders', {
        name,
        parent_id: parent || null,
        sort_order: order,
      });
      reveal(parent);
      onGroup(row.id);
      setExpanded((value) => [...new Set([...value, row.id])]);
      cancelled.current = false;
      setRename({ key: `folder:${row.id}`, value: name });
    });
  const closeDrag = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverParent.current = null;
    setActive(null);
    setProjection(null);
    projectionRef.current = null;
  };
  const moveDrag = (event: DragMoveEvent) => {
    if (!active || !event.over) return;
    const rect = event.active.rect.current.translated;
    const after =
      !!rect && rect.top + rect.height / 2 > event.over.rect.top + event.over.rect.height / 2;
    const next = projectTreeMove(
      entries,
      visible,
      active.key,
      String(event.over.id),
      event.delta.x,
      after,
    );
    projectionRef.current = next;
    setProjection(next);
    const parent = next?.move.parentId ?? (next?.parentName === '未分组' ? ungroupedId : null);
    if (parent !== hoverParent.current) {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
      hoverParent.current = parent;
      if (parent && !expanded.includes(parent))
        hoverTimer.current = setTimeout(
          () => setExpanded((value) => [...new Set([...value, parent])]),
          450,
        );
    }
  };
  const finishDrag = () => {
    const next = projectionRef.current;
    const source = active;
    closeDrag();
    if (!next || !source) return;
    const parent = source.kind === 'note' && !next.move.parentId ? ungroupedId : next.move.parentId;
    const changed = entries.map((entry) =>
      entry.key === source.key ? { ...entry, parent } : entry,
    );
    const siblings = sortTreeEntries(
      changed.filter((entry) => entry.parent === parent && entry.key !== source.key),
    );
    const index = next.move.before
      ? siblings.findIndex(
          (entry) => entry.id === next.move.before!.id && entry.kind === next.move.before!.kind,
        )
      : siblings.length;
    siblings.splice(
      Math.max(0, index),
      0,
      changed.find((entry) => entry.key === source.key)!,
    );
    const ranks = new Map(siblings.map((entry, index) => [entry.key, (index + 1) * 1024]));
    setOptimistic(
      changed.map((entry) =>
        ranks.has(entry.key)
          ? { ...entry, row: { ...entry.row!, sort_order: ranks.get(entry.key) } }
          : entry,
      ),
    );
    void run(async () => {
      try {
        await flushAll();
        await db.reorderNotes(next.move);
        if (source.kind === 'note' && selected?.id === source.id) onGroup(next.move.parentId ?? '');
        if (next.move.parentId) reveal(next.move.parentId);
        await onRefresh();
      } finally {
        setOptimistic(null);
      }
    }, false);
  };
  const indicator = (slot: string): ReactNode =>
    projection?.slot === slot ? (
      <motion.div
        key="drop-indicator"
        layoutId="notes-drop-indicator"
        className="notes-drop-indicator"
        data-drop-parent={projection.move.parentId ?? ''}
        data-drop-depth={projection.depth}
        style={{
          marginInlineStart: 10 + projection.depth * noteTreeIndent,
          ...(visible.length > 100
            ? {
                position: 'absolute',
                top: slot.startsWith('before:') ? -2 : noteTreeRowHeight - 2,
                left: 0,
                right: 0,
                zIndex: 2,
                marginBlock: 0,
              }
            : {}),
        }}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: reduced ? 0 : 0.16, ease: [0.23, 1, 0.32, 1] }}
      >
        <span />
      </motion.div>
    ) : null;
  const bookmarks = useMemo(
    () => (document ? noteBlocks(document).filter((block) => block.attrs.bookmarked) : []),
    [document],
  );
  const actionsRef = useRef<TreeRowActions>(null!);
  const rowActions = useMemo<TreeRowActions>(
    () => ({
      onRenameValue: (value) => actionsRef.current.onRenameValue(value),
      onRenameCommit: () => actionsRef.current.onRenameCommit(),
      onRenameCancel: () => actionsRef.current.onRenameCancel(),
      onRename: (entry) => actionsRef.current.onRename(entry),
      onToggle: (id) => actionsRef.current.onToggle(id),
      onSelect: (entry) => actionsRef.current.onSelect(entry),
      onMenu: (entry, anchor) => actionsRef.current.onMenu(entry, anchor),
    }),
    [],
  );
  actionsRef.current = {
    onRenameValue: (value) => setRename((current) => (current ? { ...current, value } : null)),
    onRenameCommit: commitRename,
    onRenameCancel: () => {
      cancelled.current = true;
      setRename(null);
    },
    onRename: startRename,
    onToggle: toggle,
    onSelect: (entry) => {
      onGroup(entry.parent === ungroupedId ? '' : (entry.parent ?? ''));
      onSelect(entry.id);
    },
    onMenu: (entry, anchor) => {
      setMenuOpen((open) => (menu?.entry.key === entry.key ? !open : true));
      setMenu({ entry, anchor });
      setViews(null);
    },
  };
  const selectedMenu = menu
    ? (entries.find((entry) => entry.key === menu.entry.key) ?? menu.entry)
    : null;
  return (
    <aside
      className="notes-sidebar"
      id={id}
      aria-label="笔记侧栏"
      ref={host}
      inert={!sidebarVisible}
    >
      <section
        className="notes-documents"
        style={bookmarks.length ? { flexBasis: `${ratio}%` } : undefined}
        aria-label="笔记导航"
      >
        <div className="notes-sidebar-title">
          <BookOpen size={19} />
          <strong>笔记</strong>
          <Button
            className="notes-close-sidebar"
            variant="ghost"
            aria-label="收起笔记侧栏"
            aria-controls={id}
            aria-expanded={true}
            onClick={onClose}
          >
            <PanelLeftClose size={17} />
          </Button>
        </div>
        <div className="notes-sidebar-heading notes-sidebar-navigation">
          <SegmentedControl
            label="笔记导航"
            className="notes-view-switch"
            value={sidebarView}
            options={[
              { value: 'directory', label: '目录', panelId: `${panelId}-directory` },
              { value: 'outline', label: '大纲', panelId: `${panelId}-outline` },
            ]}
            onValueChange={(value) => {
              setSidebarView(value);
              setMenuOpen(false);
              setViews(null);
            }}
          />
          <div className="notes-sidebar-tools">
            <div className="notes-directory-actions" hidden={sidebarView !== 'directory'}>
              <Button
                variant="ghost"
                aria-label="新建分组"
                title="新建分组"
                disabled={busy}
                onClick={() => createGroup()}
              >
                <FolderPlus size={16} />
              </Button>
              <Button
                variant="ghost"
                aria-label="定位当前笔记"
                title="定位当前笔记"
                disabled={!directorySelection}
                onClick={() => {
                  onLocate();
                  if (directorySelection) reveal(text(directorySelection, 'folder_id'));
                  setLocating(true);
                }}
              >
                <LocateFixed size={16} />
              </Button>
              <Button
                variant="ghost"
                aria-label={openFolders.size ? '全部折叠' : '全部展开'}
                title={openFolders.size ? '全部折叠' : '全部展开'}
                onClick={() => {
                  setFoldVersion((version) => version + 1);
                  if (search) setSearchCollapsed(openFolders.size ? folderIds : []);
                  else setExpanded(openFolders.size ? [] : folderIds);
                }}
              >
                {openFolders.size ? <ChevronsDownUp size={16} /> : <ChevronsUpDown size={16} />}
              </Button>
            </div>
          </div>
        </div>
        <div
          className="notes-directory-panel"
          id={`${panelId}-directory`}
          role="tabpanel"
          aria-label="目录"
          hidden={sidebarView !== 'directory'}
        >
          <div className="notes-tree-filters">
            <SearchField
              aria-label="搜索笔记"
              value={search}
              onChange={(value) => {
                setSearchCollapsed([]);
                onSearch(value);
              }}
              variant="secondary"
              fullWidth
            >
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input placeholder="搜索笔记…" />
                <SearchField.ClearButton aria-label="清空搜索" />
              </SearchField.Group>
            </SearchField>
          </div>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={(event) => {
              const entry = visible.find((entry) => entry.key === event.active.id);
              if (!entry) return;
              setMenuOpen(false);
              setActive(entry);
              if (entry.kind === 'folder')
                setExpanded((value) => value.filter((id) => id !== entry.id));
            }}
            onDragMove={moveDrag}
            onDragOver={moveDrag}
            onDragEnd={finishDrag}
            onDragCancel={closeDrag}
            accessibility={{
              screenReaderInstructions: {
                draggable:
                  '长按提起项目，或按空格开始拖动，方向键调整位置和层级，回车放下，Escape取消。',
              },
            }}
          >
            <NotesTreeViewport
              items={visible}
              foldVersion={foldVersion}
              animate={sidebarVisible && !reduced}
              activeKey={active?.key}
              revealKey={
                rename?.key ??
                (locating && directorySelection ? `note:${directorySelection.id}` : undefined)
              }
              render={(entry) => (
                <>
                  {indicator(`before:${entry.key}`)}
                  <TreeRow
                    entry={entry}
                    open={openFolders.has(entry.id)}
                    selected={entry.kind === 'note' && directorySelection?.id === entry.id}
                    group={entry.kind !== 'note' && (group || ungroupedId) === entry.id}
                    locating={locating && directorySelection?.id === entry.id}
                    busy={busy}
                    rename={rename?.key === entry.key ? rename : null}
                    actions={rowActions}
                  />
                  {indicator(`after:${entry.key}`)}
                </>
              )}
            />
            {createPortal(
              <DragOverlay
                dropAnimation={
                  reduced ? null : { duration: 180, easing: 'cubic-bezier(0.23,1,0.32,1)' }
                }
              >
                {active ? (
                  <div className="notes-drag-overlay">
                    {active.kind === 'note' && <FileText size={17} />}
                    <div>
                      <strong>{active.name}</strong>
                      <AnimatePresence mode="popLayout">
                        <motion.small
                          key={projection?.parentName ?? 'original'}
                          initial={{ opacity: 0, transform: 'translateY(3px)' }}
                          animate={{ opacity: 1, transform: 'translateY(0px)' }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: reduced ? 0 : 0.12 }}
                        >
                          {projection ? `移入 ${projection.parentName}` : '拖动调整位置'}
                        </motion.small>
                      </AnimatePresence>
                    </div>
                  </div>
                ) : null}
              </DragOverlay>,
              window.document.body,
            )}
          </DndContext>
          <div className="notes-tree-footer">
            <Button variant="ghost" type="button" className="notes-import" onClick={onImport}>
              导入 Markdown
            </Button>
            <Button
              variant="ghost"
              aria-label="笔记视图与回收站"
              onClick={(event) => {
                setViews(views ? null : event.currentTarget);
                setMenuOpen(false);
              }}
            >
              <MoreHorizontal size={15} />
            </Button>
          </div>
        </div>
        <div
          className="notes-outline-panel"
          id={`${panelId}-outline`}
          role="tabpanel"
          aria-label="大纲"
          hidden={sidebarView !== 'outline'}
        >
          <NoteOutline
            document={document}
            documentId={selected?.id}
            enabled={sidebarView === 'outline'}
            animate={sidebarVisible && !reduced}
            onJump={onJump}
          />
        </div>
      </section>
      <div
        className="notes-section-resizer"
        hidden={!bookmarks.length}
        role="separator"
        tabIndex={0}
        aria-label="调整导航与书签比例"
        aria-orientation="horizontal"
        aria-valuenow={Math.round(ratio)}
        aria-valuemin={25}
        aria-valuemax={80}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            setRatio((n) => Math.min(80, Math.max(25, n + (event.key === 'ArrowDown' ? 2 : -2))));
          }
        }}
        onPointerDown={(event) => {
          const target = event.currentTarget;
          target.setPointerCapture(event.pointerId);
          const move = (event: PointerEvent) => {
            const rect = host.current!.getBoundingClientRect();
            setRatio(Math.min(80, Math.max(25, ((event.clientY - rect.top) / rect.height) * 100)));
          };
          const end = () => {
            target.removeEventListener('pointermove', move);
            target.removeEventListener('pointerup', end);
            target.removeEventListener('pointercancel', end);
          };
          target.addEventListener('pointermove', move);
          target.addEventListener('pointerup', end);
          target.addEventListener('pointercancel', end);
        }}
      />
      <section
        className="notes-bookmarks"
        data-empty={!bookmarks.length || undefined}
        aria-label="段落书签"
      >
        <div className="notes-sidebar-heading">
          <strong>书签</strong>
          <span>{bookmarks.length || ''}</span>
        </div>
        <div className="notes-bookmark-list">
          {bookmarks.length ? (
            bookmarks.map((block) => (
              <Button
                variant="ghost"
                type="button"
                key={block.id}
                onClick={() => {
                  const target = window.document.querySelector<HTMLElement>(
                    `.notes-workspace [data-block-id="${CSS.escape(block.id)}"]`,
                  );
                  target?.scrollIntoView({
                    block: 'center',
                    behavior: reduced ? 'instant' : 'smooth',
                  });
                  if (target) {
                    target.classList.add('note-bookmark-target');
                    setTimeout(() => target.classList.remove('note-bookmark-target'), 1000);
                    onJump?.();
                  }
                }}
              >
                <Bookmark size={14} />
                <span>{blockText(block) || '空段落'}</span>
              </Button>
            ))
          ) : (
            <p className="notes-sidebar-empty">
              {selected ? '从段落菜单添加书签' : '打开笔记后查看段落书签'}
            </p>
          )}
        </div>
      </section>
      <FloatingMenu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        anchor={menu?.anchor ?? null}
        label="笔记与分组管理"
      >
        {selectedMenu?.kind === 'note' ? (
          <>
            <NoteFileMenuItems
              note={selectedMenu.row!}
              onRename={() => startRename(selectedMenu)}
              onFavorite={() =>
                void run(async () => {
                  await flushAll();
                  await db.update('official.notes', 'documents', selectedMenu.id, {
                    favorite: number(selectedMenu.row!, 'favorite') ? 0 : 1,
                  });
                })
              }
              onExport={() =>
                void run(async () => {
                  if (await exportMarkdownNote(selectedMenu.id)) notify('笔记和图片附件已导出');
                })
              }
              onMove={() =>
                setMoving({
                  entry: selectedMenu,
                  parent: selectedMenu.parent === ungroupedId ? '' : (selectedMenu.parent ?? ''),
                })
              }
            />
            <FloatingMenuSeparator />
            <NoteTrashMenuItems
              trash={false}
              onAction={(operation) =>
                void run(() => changeNoteTrash(client, selectedMenu.id, operation), false)
              }
            />
          </>
        ) : (
          selectedMenu?.kind === 'folder' && (
            <>
              <FloatingMenuItem onSelect={() => startRename(selectedMenu)}>
                <Pencil size={16} />
                重命名分组
              </FloatingMenuItem>
              <FloatingMenuItem onSelect={() => createGroup(selectedMenu.id)}>
                <FolderPlus size={16} />
                新建子分组
              </FloatingMenuItem>
              <FloatingMenuItem
                onSelect={() =>
                  setMoving({ entry: selectedMenu, parent: selectedMenu.parent ?? '' })
                }
              >
                移动到分组…
              </FloatingMenuItem>
              <FloatingMenuSeparator />
              <FloatingMenuItem
                className="notes-menu-danger"
                onSelect={() =>
                  void run(async () => {
                    if (
                      !(await confirmDialog({
                        title: '删除这个分组？',
                        description: '该分组中的笔记和子分组会移到上一级。',
                        confirmLabel: '删除分组',
                        variant: 'danger',
                      }))
                    )
                      return;
                    await flushAll();
                    await db.remove('official.notes', 'folders', selectedMenu.id);
                    if (group === selectedMenu.id) onGroup(selectedMenu.parent ?? '');
                    notify('分组已删除');
                  })
                }
              >
                <Trash2 size={16} />
                删除分组
              </FloatingMenuItem>
            </>
          )
        )}
      </FloatingMenu>
      <FloatingMenu
        open={!!views}
        onOpenChange={(open) => {
          if (!open) setViews(null);
        }}
        anchor={views}
        label="笔记视图"
      >
        {(Object.keys(noteViews) as NoteView[]).map((value) => (
          <FloatingMenuItem key={value} checked={filter === value} onSelect={() => onFilter(value)}>
            {noteViews[value]}
          </FloatingMenuItem>
        ))}
      </FloatingMenu>
      <Dialog
        open={!!moving}
        onOpenChange={(open) => {
          if (!open) setMoving(null);
        }}
        title="移动到分组"
      >
        <Select
          aria-label="目标分组"
          value={moving?.parent ?? ''}
          onChange={(event) =>
            setMoving((value) => (value ? { ...value, parent: event.target.value } : null))
          }
        >
          <option value="">{moving?.entry.kind === 'folder' ? '根级' : '未分组'}</option>
          {folders
            .filter(
              (folder) =>
                moving?.entry.kind !== 'folder' ||
                (folder.id !== moving.entry.id &&
                  !descendantIds(entries, moving.entry.id).has(folder.id)),
            )
            .map((folder) => (
              <option key={folder.id} value={folder.id}>
                {text(folder, 'name')}
              </option>
            ))}
        </Select>
        <DialogFooter>
          <Button onClick={() => setMoving(null)}>取消</Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                if (!moving || moving.entry.kind === 'ungrouped') return;
                await flushAll();
                await db.reorderNotes({
                  kind: moving.entry.kind,
                  id: moving.entry.id,
                  parentId: moving.parent || null,
                });
                reveal(moving.parent);
              })
            }
          >
            移动
          </Button>
        </DialogFooter>
      </Dialog>
    </aside>
  );
}
