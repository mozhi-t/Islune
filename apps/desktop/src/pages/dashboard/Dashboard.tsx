import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import {
  Copy,
  Images,
  PencilLine,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Settings2,
  Trash2,
  Undo2,
} from 'lucide-react';
import {
  Button,
  Dialog,
  DialogFooter,
  FloatingMenu,
  FloatingMenuItem,
  PageLoading,
  QueryError,
} from '@islune/ui';
import { PageHeader } from '../../components/PageHeader';
import { call, type PluginInfo } from '../../services/core';
import { registerSave } from '../../services/autosave';
import { useAppStore } from '../../stores/app';
import { PluginWidget } from '../../components/DeclarativePlugin';
import { PluginSurface } from '../../plugin-system/PluginSurface';
import { embeddedEntry } from '../../plugin-system/registry';
import {
  catalog,
  contentRows as boardContentRows,
  defaults,
  definition,
  fits,
  measure,
  migrate,
  sized,
  system,
  vacancy,
  type Contribution,
  type Definition,
  type Layouts,
  type Widget,
} from './layout';
import { PersonalDialog } from './PersonalWidgets';
import { photoSession } from './photos';
import { DashboardActive, SystemWidget } from './SystemWidget';
import { pluginIcon, type RegisteredIcons } from '../../plugin-system/registry';
import { resolveIcon } from '@islune/ui/icons';
import { WidgetPicker, WidgetPreview } from './WidgetPicker';
import { WidgetGrid } from './WidgetGrid';
import {
  practiceAction,
  practiceSnapshot,
  practicing,
  type TourSession,
} from '../../app/onboarding/tourSession';
import { prepareCardDissolve } from '../../app/card-particles';
import './dashboard.css';

const desktop = isTauri();
const key = ['dashboard'];
const empty: PluginInfo[] = [];
interface Menu {
  item: Widget;
  anchor: { x: number; y: number };
}
interface Props {
  active: boolean;
  tour?: TourSession;
  expand: boolean;
  onStartupReady?: () => void;
  onNotifications: () => void;
}
function Dashboard({ active, tour, expand: allowExpand, onStartupReady, onNotifications }: Props) {
  const practice = tour && practicing(tour.state.page);
  const snapshot = tour && practiceSnapshot(tour.state);
  const lessonAction = tour && practiceAction(tour.state);
  // A full board still has room for the exercise. Only the temporary copy may grow.
  const expand = allowExpand || !!practice;
  const client = useQueryClient();
  const notify = useAppStore((s) => s.notify);
  const grid = useRef<HTMLDivElement | null>(null);
  const [editingBoard, setEditing] = useState(false);
  const editing = tour ? !!practice : editingBoard;
  const [grownRows, setGrownRows] = useState(0);
  const [boardMenu, setMenu] = useState<Menu>();
  const [boardPicker, setPicker] = useState<Widget | 'add'>();
  const [boardPersonal, setPersonal] = useState<Widget>();
  const [pictures] = useState(photoSession);
  const [configured, setConfigured] = useState<Widget>();
  const [page, setPage] = useState(0);
  const [history, setHistory] = useState<Widget[][]>([]);
  const [future, setFuture] = useState<Widget[][]>([]);
  const [draft, setDraft] = useState<Widget[]>();
  const query = useQuery({
    queryKey: key,
    queryFn: () => (desktop ? call<Layouts>('dashboard_load') : Promise.resolve<Layouts>({})),
    networkMode: 'always',
    staleTime: Infinity,
  });
  const plugins = useQuery({
    queryKey: ['plugins'],
    queryFn: () => call<PluginInfo[]>('plugin_list'),
    enabled: desktop,
    networkMode: 'always',
    refetchOnMount: false,
  });
  const contributions = useQuery({
    queryKey: ['plugin-contributions'],
    queryFn: () => call<RegisteredIcons & { widgets?: Contribution[] }>('plugin_contributions'),
    enabled: desktop,
    networkMode: 'always',
    refetchOnMount: false,
  });
  const loading = query.isPending || (desktop && (plugins.isPending || contributions.isPending));
  const [metrics, setMetrics] = useState(() => measure(0, 0));
  const measured = metrics.width > 0 && metrics.height > 0;
  useEffect(() => {
    if (loading || !onStartupReady) return;
    const board = grid.current;
    if (!board || query.isError) {
      onStartupReady();
      return;
    }
    // The layout query can finish before ResizeObserver has mounted even one tile.
    // Give the first populated frame a chance to paint, with a bound for slow plugins.
    let frame = 0;
    const observer = new MutationObserver(check);
    const timeout = window.setTimeout(finish, 1500);
    function stop() {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
    }
    function finish() {
      stop();
      onStartupReady?.();
    }
    function check() {
      cancelAnimationFrame(frame);
      if (!measured || board?.querySelector('[aria-busy="true"]')) return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(finish);
      });
    }
    observer.observe(board, { subtree: true, childList: true, attributeFilter: ['aria-busy'] });
    check();
    return stop;
  }, [loading, measured, query.isError, onStartupReady]);
  const observe = useCallback((node: HTMLDivElement | null) => {
    grid.current = node;
    if (!node) return;
    const observer = new ResizeObserver(
      ([
        {
          contentRect: { width, height },
        },
      ]) => {
        if (width > 0 && height > 0)
          setMetrics((last) =>
            last.width === width && last.height === height ? last : measure(width, height),
          );
      },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const installed = plugins.data ?? empty;
  const available = installed;
  const initial = useMemo(
    () => defaults(available, metrics, contributions.data?.widgets),
    [available, metrics.columns >= 12, contributions.data],
  );
  const list = useMemo(
    () => catalog(contributions.data?.widgets ?? [], available, metrics),
    [available, contributions.data, metrics],
  );
  const board = snapshot?.board ?? draft;
  const all = useMemo(
    () =>
      migrate(
        board ? { board } : (query.data ?? {}),
        initial,
        metrics.width,
        metrics,
        list,
        expand,
      ),
    [board, query.data, initial, metrics, list, expand],
  );
  const pages = useMemo(
    () => [...new Set(all.map((w) => w.page ?? 0))].sort((a, b) => a - b),
    [all],
  );
  const tile = snapshot && all.find((item) => item.instanceId === snapshot.id);
  const menu = tour
    ? tile && tour.state.menu && { item: tile, anchor: tour.state.menu }
    : boardMenu;
  const picker = tour
    ? tour.state.picking && lessonAction !== 'text'
      ? (tile ?? 'add')
      : undefined
    : boardPicker;
  const personal = tour
    ? tour.state.picking && lessonAction === 'text'
      ? tile
      : undefined
    : boardPersonal;
  const current = tile?.page ?? (pages.includes(page) ? page : (pages[0] ?? 0));
  const items = useMemo(() => all.filter((w) => (w.page ?? 0) === current), [all, current]);
  const usedRows = useMemo(() => boardContentRows(items, current), [items, current]);
  const boardRows = expand ? Math.max(metrics.rows, usedRows, grownRows) : metrics.rows;
  const boardMetrics = useMemo(
    () => (boardRows === metrics.rows ? metrics : { ...metrics, rows: boardRows }),
    [metrics, boardRows],
  );
  useEffect(() => {
    setGrownRows(0);
  }, [expand, current]);
  useEffect(() => {
    if (grid.current) grid.current.scrollTop = 0;
  }, [current]);
  const pending = useRef<Layouts | null>(null);
  const writing = useRef<Promise<void> | null>(null);
  const visible = useRef(true);
  function flush(): Promise<void> {
    if (writing.current) return writing.current;
    if (!pending.current) return Promise.resolve();
    writing.current = (async () => {
      await client.cancelQueries({ queryKey: key, exact: true });
      while (pending.current) {
        const snapshot = pending.current;
        if (desktop) {
          const previous = client.getQueryData<Layouts>(key)?.board ?? [];
          const { layouts, removed } = await pictures.save(snapshot, previous);
          client.setQueryData(key, layouts);
          if (removed.size) {
            for (const id of removed)
              client.removeQueries({ queryKey: ['dashboard', 'image', id], exact: true });
            // Committed deletions cannot be restored from a dangling attachment reference.
            const valid = (stack: Widget[][]) =>
              stack.filter((board) => ![...pictures.ids(board)].some((id) => removed.has(id)));
            setHistory(valid);
            setFuture(valid);
          }
        } else client.setQueryData(key, snapshot);
        if (pending.current === snapshot) {
          pending.current = null;
          if (visible.current) setDraft(undefined);
        }
      }
    })()
      .catch((error: Error) => {
        notify('主页保存失败，' + error.message, 'error', {
          action: { label: '重试', onPress: () => void flush().catch(() => {}) },
        });
        throw error;
      })
      .finally(() => {
        writing.current = null;
      });
    return writing.current;
  }
  useEffect(() => {
    visible.current = true;
    const stop = registerSave('dashboard', flush);
    return () => {
      visible.current = false;
      void flush()
        .catch(() => {})
        .finally(stop);
    };
  }, []);
  function edit(open: boolean) {
    if (tour) {
      tour.send({ type: 'go', page: open ? 'tools' : 'sidebar' });
      return;
    }
    if (!open)
      void flush().catch(() => {
        if (visible.current) setEditing(true);
      });
    setEditing(open);
  }
  useEffect(() => {
    if (active) return;
    setMenu(undefined);
    setPicker(undefined);
    setPersonal(undefined);
    setConfigured(undefined);
    setEditing(false);
    void flush().catch(() => {});
  }, [active]);
  function apply(next: Widget[]) {
    pending.current = { ...query.data, board: next };
    setDraft(next);
    if (!editing) void flush().catch(() => {});
  }
  function change(next: Widget[]) {
    if (tour) {
      tour.send({ type: 'move', board: next });
      return;
    }
    if (
      next.length === all.length &&
      next.every(
        (w, i) =>
          w === all[i] ||
          (w.instanceId === all[i].instanceId &&
            w.settings === all[i].settings &&
            w.x === all[i].x &&
            w.y === all[i].y &&
            w.w === all[i].w &&
            w.h === all[i].h),
      )
    )
      return;
    setHistory((h) => [...h.slice(-29), all]);
    setFuture([]);
    apply(next);
  }
  function step(redo: boolean) {
    // A pending commit may be reclaiming an image used by the previous snapshot.
    if (writing.current) return;
    const previous = (redo ? future : history).at(-1);
    if (!previous) return;
    (redo ? setHistory : setFuture)((h) => [...h, all]);
    (redo ? setFuture : setHistory)((h) => h.slice(0, -1));
    apply(previous);
  }
  useEffect(() => {
    if (tour || !active || !editing || picker || personal || configured || menu) return;
    function keys(e: KeyboardEvent) {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') edit(false);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        step(e.shiftKey);
      }
    }
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });
  function openPicker(value: Widget | 'add') {
    if (tour) tour.send({ type: 'pick' });
    else setPicker(value);
  }
  function choose(d: Definition) {
    const old = picker === 'add' ? undefined : picker;
    const rest = items.filter((w) => w.instanceId !== old?.instanceId);
    const tile = {
      instanceId: crypto.randomUUID(),
      widgetId: d.id,
      pluginId: d.pluginId,
      ...sized(old ?? d, d, boardMetrics),
      page: current,
      x: old?.x ?? 0,
      y: old?.y ?? 0,
      settings: {},
    };
    const bounds = expand ? { ...boardMetrics, rows: boardRows + tile.h } : boardMetrics;
    const spot = fits(tile, rest, bounds)
      ? tile
      : (vacancy(tile, rest, old, bounds) ??
        vacancy({ ...tile, ...sized({ w: 2, h: 2 }, d, boardMetrics) }, rest, old, bounds));
    if (!spot) return false;
    const board = old
      ? all.map((w) => (w.instanceId === old.instanceId ? spot : w))
      : [...all, spot];
    if (tour) tour.send({ type: 'choose', id: spot.instanceId, board });
    else {
      change(board);
      setPicker(undefined);
    }
    return true;
  }
  function remove(item: Widget) {
    if (tour && (tour.state.page !== 'remove' || item !== tile)) return;
    const card = grid.current?.querySelector<HTMLElement>(
      '[data-instance="' + CSS.escape(item.instanceId) + '"]',
    );
    if (card) prepareCardDissolve(card)?.();
    if (tour) tour.send({ type: 'remove', id: item.instanceId });
    else change(all.filter((w) => w.instanceId !== item.instanceId));
  }
  function context(item: Widget, x: number, y: number) {
    if (tour) tour.send({ type: 'menu', id: item.instanceId, x, y });
    else setMenu({ item, anchor: { x, y } });
  }
  function plugin(w: Widget) {
    return installed.find((p) => p.enabled && p.id === w.pluginId);
  }
  function body(item: Widget) {
    const d = definition(list, item);
    // Plugin previews are declarative. A throwaway instance must not start a plugin runtime.
    if (tile === item && d && d.pluginId !== system) return <WidgetPreview d={d} />;
    if (item.pluginId === system)
      return (
        <SystemWidget
          id={item.widgetId}
          item={item}
          open={onNotifications}
          update={(settings) => change(all.map((w) => (w === item ? { ...w, settings } : w)))}
        />
      );
    const info = plugin(item);
    const PluginIcon = resolveIcon(d?.icon) ?? pluginIcon(info, contributions.data);
    const entry = embeddedEntry(info);
    return (
      <>
        <strong className="plugin-heading">
          <PluginIcon size={16} />
          {String(
            item.settings.title ||
              d?.title ||
              installed.find((p) => p.id === item.pluginId)?.name ||
              item.widgetId,
          )}
        </strong>
        <div className="widget-body">
          {info && entry ? (
            <PluginSurface
              key={info.version}
              id={item.pluginId}
              entry={entry}
              version={info.version}
              widget={item}
              backgroundWidget={!active}
              startingWidget={!!onStartupReady}
              onWidgetMenu={(x, y) => context(item, x, y)}
            />
          ) : info && d ? (
            <PluginWidget
              pluginId={info.id}
              backgroundWidget={!active}
              entrypoint={d.entrypoint ?? 'render'}
              payload={{
                widgetId: item.widgetId,
                instanceId: item.instanceId,
                w: item.w,
                h: item.h,
              }}
            />
          ) : (
            <div className="widget-empty">
              插件已停用或不可用<Link to="/settings?section=plugins">前往插件管理</Link>
            </div>
          )}
        </div>
      </>
    );
  }
  const selected = items.find((w) => w.instanceId === menu?.item.instanceId);
  const configuredPlugin = configured && plugin(configured);
  const entry = embeddedEntry(configuredPlugin);
  if (loading) return <PageLoading label="正在加载主页" />;
  if (query.error && !query.data) return <QueryError error={query.error} retry={query.refetch} />;
  return (
    <DashboardActive.Provider value={active}>
      <PageHeader
        title="主页"
        meta={
          practice ? (
            <span className="edit-hint">练习模式 · 不会更改主页布局</span>
          ) : pages.length > 1 ? (
            <div className="board-pages">
              <Button
                disabled={current === pages[0]}
                onClick={() => setPage(pages[pages.indexOf(current) - 1])}
              >
                上一页
              </Button>
              {pages.indexOf(current) + 1} / {pages.length}
              <Button
                disabled={current === pages.at(-1)}
                onClick={() => setPage(pages[pages.indexOf(current) + 1])}
              >
                下一页
              </Button>
            </div>
          ) : editing ? (
            <span className="edit-hint">拖动组件调整位置，拖动四角调整大小</span>
          ) : undefined
        }
        actionMenu={active ? { label: '主页', open: editing, onOpenChange: edit } : undefined}
        actions={
          active && (
            <>
              <Button
                aria-label="撤销"
                title="撤销（Ctrl+Z）"
                disabled={!!tour || !history.length}
                onClick={() => step(false)}
              >
                <Undo2 />
              </Button>
              <Button
                aria-label="重做"
                title="重做（Ctrl+Shift+Z）"
                disabled={!!tour || !future.length}
                onClick={() => step(true)}
              >
                <Redo2 />
              </Button>
              <Button
                disabled={!!tour}
                onClick={() => change(defaults(available, metrics, contributions.data?.widgets))}
              >
                <RotateCcw />
                重置
              </Button>
              <Button data-tour="add-widget" onClick={() => openPicker('add')}>
                <Plus />
                添加组件
              </Button>
            </>
          )
        }
      />
      <WidgetGrid
        metrics={boardMetrics}
        observe={observe}
        items={items}
        definitions={list}
        editing={editing}
        expandable={expand}
        selected={selected?.instanceId}
        practiceId={tile?.instanceId}
        removable={!tour || tour.state.page === 'remove'}
        onMenu={context}
        onRemove={remove}
        onGrowRows={(rows) =>
          setGrownRows((currentRows) => (rows === 0 ? 0 : Math.max(currentRows, rows)))
        }
        onChange={(next) => change([...all.filter((w) => (w.page ?? 0) !== current), ...next])}
      >
        {body}
      </WidgetGrid>
      {!all.length && (
        <div className="empty-home">
          <Button onClick={() => openPicker('add')}>
            <Plus />
            添加第一个组件
          </Button>
        </div>
      )}
      <FloatingMenu
        open={!!menu}
        anchor={menu?.anchor ?? null}
        onOpenChange={(v) => {
          // The tour controls its own outside clicks and Escape, including clicks on the coach.
          if (!v && !tour) setMenu(undefined);
        }}
        label="小组件操作"
      >
        {selected && (
          <>
            {selected.pluginId === system && selected.widgetId === 'text' && (
              <FloatingMenuItem
                data-tour="edit-text"
                disabled={!!tour && lessonAction !== 'text'}
                onSelect={() => (tour ? tour.send({ type: 'pick' }) : setPersonal(selected))}
              >
                <PencilLine />
                修改文本
              </FloatingMenuItem>
            )}
            {selected.pluginId === system && selected.widgetId === 'photo' && (
              <FloatingMenuItem disabled={!!tour} onSelect={() => setPersonal(selected)}>
                <Images />
                替换图片
              </FloatingMenuItem>
            )}
            <FloatingMenuItem
              data-tour="replace-widget"
              disabled={!!tour && lessonAction !== 'replace'}
              onSelect={() => openPicker(selected)}
            >
              <RefreshCw />
              替换小组件
            </FloatingMenuItem>
            <FloatingMenuItem
              disabled={!!tour}
              onSelect={() => {
                const copy = vacancy(
                  { ...selected, instanceId: crypto.randomUUID() },
                  items,
                  undefined,
                  expand ? { ...boardMetrics, rows: boardRows + selected.h } : boardMetrics,
                );
                if (copy) change([...all, copy]);
                else notify('空位不足，请缩小或移除其他组件', 'info');
              }}
            >
              <Copy />
              复制组件
            </FloatingMenuItem>
            {embeddedEntry(plugin(selected)) && (
              <FloatingMenuItem disabled={!!tour} onSelect={() => setConfigured(selected)}>
                <Settings2 />
                组件设置
              </FloatingMenuItem>
            )}
            <FloatingMenuItem
              data-tour="remove-widget"
              disabled={!!tour && lessonAction !== 'remove'}
              className="remove-tile"
              onSelect={() => remove(selected)}
            >
              <Trash2 />
              删除小组件
            </FloatingMenuItem>
          </>
        )}
      </FloatingMenu>
      {picker && (
        <WidgetPicker
          definitions={list}
          replace={picker !== 'add'}
          onChoose={choose}
          practice={tour ? { current: tile } : undefined}
          close={() => (tour ? tour.send({ type: 'dismiss' }) : setPicker(undefined))}
        />
      )}
      {personal && (
        <PersonalDialog
          key={personal.instanceId}
          item={personal}
          close={() => (tour ? tour.send({ type: 'dismiss' }) : setPersonal(undefined))}
          apply={(settings) => {
            const next = all.map((w) =>
              w.instanceId === personal.instanceId ? { ...w, settings } : w,
            );
            if (tour) tour.send({ type: 'choose', id: personal.instanceId, board: next });
            else {
              change(next);
              setPersonal(undefined);
            }
          }}
        />
      )}
      <Dialog
        open={!!configured}
        onOpenChange={(v) => {
          if (!v) setConfigured(undefined);
        }}
        title="组件设置"
      >
        {entry && configured && configuredPlugin && (
          <PluginSurface
            id={configured.pluginId}
            entry={entry}
            version={configuredPlugin.version}
            widget={configured}
            configureWidget
            onWidgetSettings={(settings) => setConfigured((w) => w && { ...w, settings })}
          />
        )}
        <DialogFooter>
          <Button
            variant="primary"
            onClick={() => {
              if (configured)
                change(all.map((w) => (w.instanceId === configured.instanceId ? configured : w)));
              setConfigured(undefined);
            }}
          >
            应用
          </Button>
        </DialogFooter>
      </Dialog>
    </DashboardActive.Provider>
  );
}

export default memo(Dashboard);
