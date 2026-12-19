import { legacyList, LegacyTasks, LegacyDocuments } from './CompactRows';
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
import { OfficialPluginSurface, packagedOfficialUi } from '../plugins/OfficialPluginSurface';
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
import { widgetIcon } from './widget-icon';
import { WidgetPicker } from './WidgetPicker';
import { WidgetGrid } from './WidgetGrid';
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
  expand: boolean;
  onStartupReady?: () => void;
  onNotifications: () => void;
}
function Dashboard({ active, expand, onStartupReady, onNotifications }: Props) {
  const client = useQueryClient();
  const notify = useAppStore((s) => s.notify);
  const grid = useRef<HTMLDivElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [grownRows, setGrownRows] = useState(0);
  const [menu, setMenu] = useState<Menu>();
  const [picker, setPicker] = useState<Widget | 'add'>();
  const [personal, setPersonal] = useState<Widget>();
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
    queryFn: () => call<{ widgets?: Contribution[] }>('plugin_contributions'),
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
  const available = useMemo(
    () => installed.filter((p) => !p.id.startsWith('official.') || packagedOfficialUi(p)),
    [installed],
  );
  const initial = useMemo(() => defaults(available, metrics), [available, metrics.columns >= 12]);
  const list = useMemo(
    () => catalog(contributions.data?.widgets ?? [], available, metrics),
    [available, contributions.data, metrics],
  );
  const all = useMemo(
    () =>
      migrate(
        draft ? { board: draft } : (query.data ?? {}),
        initial,
        metrics.width,
        metrics,
        list,
        expand,
      ),
    [draft, query.data, initial, metrics, list, expand],
  );
  const pages = useMemo(
    () => [...new Set(all.map((w) => w.page ?? 0))].sort((a, b) => a - b),
    [all],
  );
  const current = pages.includes(page) ? page : (pages[0] ?? 0);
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
    if (!active || !editing || picker || personal || configured || menu) return;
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
    change(old ? all.map((w) => (w.instanceId === old.instanceId ? spot : w)) : [...all, spot]);
    setPicker(undefined);
    return true;
  }
  function remove(item: Widget) {
    const card = grid.current?.querySelector<HTMLElement>(
      '[data-instance="' + CSS.escape(item.instanceId) + '"]',
    );
    if (card) prepareCardDissolve(card)?.();
    change(all.filter((w) => w.instanceId !== item.instanceId));
  }
  function context(item: Widget, x: number, y: number) {
    setMenu({ item, anchor: { x, y } });
  }
  function plugin(w: Widget) {
    return installed.find((p) => p.enabled && p.id === w.pluginId);
  }
  // Keep lists and progress on the same live feed for packages predating today's progress view.
  const oldTaskPlugin = !contributions.data?.widgets?.some(
    (w) => w.pluginId === 'official.task-list' && w.id === 'today-progress',
  );
  function body(item: Widget) {
    const d = definition(list, item);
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
    const PluginIcon = widgetIcon(item.pluginId);
    const official = item.pluginId.startsWith('official.');
    const entry = official ? packagedOfficialUi(info) : undefined;
    const legacy =
      desktop && entry && (!d?.preview || (oldTaskPlugin && item.pluginId === 'official.task-list'))
        ? legacyList(item)
        : undefined;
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
          {legacy === 'tasks' ? (
            <LegacyTasks item={item} />
          ) : legacy ? (
            <LegacyDocuments item={item} table={legacy} />
          ) : info && entry ? (
            <OfficialPluginSurface
              key={info.version}
              id={item.pluginId}
              entry={entry}
              version={info.version}
              widget={item}
              backgroundWidget={!active}
              startingWidget={!!onStartupReady}
              onWidgetMenu={(x, y) => context(item, x, y)}
            />
          ) : info && !official && d ? (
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
  const entry = packagedOfficialUi(configuredPlugin);
  if (loading) return <PageLoading label="正在加载主页" />;
  if (query.error && !query.data) return <QueryError error={query.error} retry={query.refetch} />;
  return (
    <DashboardActive.Provider value={active}>
      <PageHeader
        title="主页"
        meta={
          pages.length > 1 ? (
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
                disabled={!history.length}
                onClick={() => step(false)}
              >
                <Undo2 />
              </Button>
              <Button
                aria-label="重做"
                title="重做（Ctrl+Shift+Z）"
                disabled={!future.length}
                onClick={() => step(true)}
              >
                <Redo2 />
              </Button>
              <Button onClick={() => change(defaults(available, metrics))}>
                <RotateCcw />
                重置
              </Button>
              <Button onClick={() => setPicker('add')}>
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
          <Button onClick={() => setPicker('add')}>
            <Plus />
            添加第一个组件
          </Button>
        </div>
      )}
      <FloatingMenu
        open={!!menu}
        anchor={menu?.anchor ?? null}
        onOpenChange={(v) => {
          if (!v) setMenu(undefined);
        }}
        label="小组件操作"
      >
        {selected && (
          <>
            {selected.pluginId === system && selected.widgetId === 'text' && (
              <FloatingMenuItem onSelect={() => setPersonal(selected)}>
                <PencilLine />
                修改文本
              </FloatingMenuItem>
            )}
            {selected.pluginId === system && selected.widgetId === 'photo' && (
              <FloatingMenuItem onSelect={() => setPersonal(selected)}>
                <Images />
                替换图片
              </FloatingMenuItem>
            )}
            <FloatingMenuItem onSelect={() => setPicker(selected)}>
              <RefreshCw />
              替换小组件
            </FloatingMenuItem>
            <FloatingMenuItem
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
            {selected.pluginId.startsWith('official.') && packagedOfficialUi(plugin(selected)) && (
              <FloatingMenuItem onSelect={() => setConfigured(selected)}>
                <Settings2 />
                组件设置
              </FloatingMenuItem>
            )}
            <FloatingMenuItem className="remove-tile" onSelect={() => remove(selected)}>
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
          close={() => setPicker(undefined)}
        />
      )}
      {personal && (
        <PersonalDialog
          key={personal.instanceId}
          item={personal}
          close={() => setPersonal(undefined)}
          apply={(settings) => {
            change(all.map((w) => (w.instanceId === personal.instanceId ? { ...w, settings } : w)));
            setPersonal(undefined);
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
          <OfficialPluginSurface
            id={configured.pluginId}
            entry={entry}
            version={configuredPlugin.version}
            widget={
              oldTaskPlugin &&
              configured.pluginId === 'official.task-list' &&
              configured.widgetId === 'today-progress'
                ? { ...configured, widgetId: 'task-progress' }
                : configured
            }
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
