import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import GridLayout, { useContainerWidth, type Layout } from 'react-grid-layout';
import {
  CalendarDays,
  CheckCheck,
  ChevronRight,
  Copy,
  FileText,
  GripVertical,
  LayoutGrid,
  Lightbulb,
  Pencil,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Settings2,
  Shapes,
  Trash2,
  Undo2,
  Wallet,
} from 'lucide-react';
import { Button, Dialog, DialogFooter, Input } from '@islune/ui';
import { PageHeader } from '../../components/PageHeader';
import { QueryError } from '../../components/QueryState';
import { useRecords } from '../../hooks/useRecords';
import { call, number, text, type PluginInfo, type Row } from '../../services/core';
import { useAppStore } from '../../stores/app';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { officialWidgetDefinitions } from './official-widget-catalog';
import { PluginWidget } from '../../components/DeclarativePlugin';
import { OfficialPluginSurface, packagedOfficialUi } from '../plugins/OfficialPluginSurface';

const LegacyWidget =
  import.meta.env.DEV || import.meta.env.VITE_ISLUNE_LEGACY_PLUGIN_PREVIEW === '1'
    ? lazy(() => import('./OfficialWidget').then((m) => ({ default: m.OfficialWidget })))
    : null;
const LegacyWidgetSettings =
  import.meta.env.DEV || import.meta.env.VITE_ISLUNE_LEGACY_PLUGIN_PREVIEW === '1'
    ? lazy(() => import('./OfficialWidget').then((m) => ({ default: m.OfficialWidgetSettings })))
    : null;

interface Widget {
  instanceId: string;
  widgetId: string;
  pluginId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  settings: Record<string, unknown>;
}
interface Definition {
  id: string;
  pluginId: string;
  title: string;
  description: string;
  icon: typeof FileText;
  w: number;
  h: number;
  entrypoint?: string;
}
const makeDefault = (): Widget[] =>
  [
    'seven-day-tasks',
    'today-tasks',
    'recent-notes',
    'recent-fragments',
    'monthly-cost',
    'recent-boards',
  ].map((id, i) => {
    const d = officialWidgetDefinitions.find((d) => d.id === id)!;
    return {
      instanceId: crypto.randomUUID(),
      widgetId: d.id,
      pluginId: d.pluginId,
      x: (i % 3) * 4,
      y: Math.floor(i / 3) * 6,
      w: 4,
      h: i < 3 ? 6 : 5,
      settings: {},
    };
  });
export default function Dashboard() {
  const { width, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true });
  const breakpoint = width >= 1200 ? 'lg' : width >= 900 ? 'md' : width >= 600 ? 'sm' : 'xs';
  const cols = { lg: 12, md: 8, sm: 4, xs: 2 }[breakpoint];
  const [layouts, setLayouts] = useState<Record<string, Widget[]>>({});
  const [toolsOpen, setToolsOpen] = useState(false);
  // The fan is the editing affordance: closing it must also disable every grid
  // handle. Layout/history stay in memory so reopening resumes the same draft.
  const editing = toolsOpen;
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [configured, setConfigured] = useState<Widget | null>(null);
  const [history, setHistory] = useState<Record<string, Widget[]>[]>([]);
  const [future, setFuture] = useState<Record<string, Widget[]>[]>([]);
  const notify = useAppStore((s) => s.notify);
  const client = useQueryClient();
  const dirtyLayout = useRef(false);
  const query = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => call<Record<string, Widget[]>>('dashboard_load'),
  });
  const plugins = useQuery({
    queryKey: ['plugins'],
    queryFn: () => call<PluginInfo[]>('plugin_list'),
  });
  const contributions = useQuery({
    queryKey: ['plugin-contributions'],
    queryFn: () =>
      call<{
        widgets?: {
          id: string;
          pluginId: string;
          name?: string;
          title?: string;
          description?: string;
          entrypoint?: string;
          defaultSize?: { w: number; h: number };
        }[];
      }>('plugin_contributions'),
  });
  const definitions: Definition[] = [
    ...officialWidgetDefinitions,
    ...(contributions.data?.widgets || [])
      .filter((d) => !d.pluginId.startsWith('official.'))
      .map((d) => ({
        id: d.id,
        pluginId: d.pluginId,
        title: d.name || d.title || d.id,
        description: d.description || '第三方插件小组件',
        icon: LayoutGrid,
        w: d.defaultSize?.w || 4,
        h: d.defaultSize?.h || 4,
        entrypoint: d.entrypoint || 'render',
      })),
  ];
  const configuredPlugin =
    configured && plugins.data?.find((plugin) => plugin.id === configured.pluginId);
  const configuredEntry = packagedOfficialUi(configuredPlugin || undefined);
  const defaults = useRef<Widget[]>(makeDefault());
  useEffect(() => {
    if (query.data && !dirtyLayout.current) setLayouts(query.data);
  }, [query.data]);
  const widgets =
    layouts[breakpoint] ||
    (layouts.lg || defaults.current).map((w, i) => ({
      ...w,
      x: (i * Math.min(4, cols)) % cols,
      y: Math.floor(i / Math.max(1, Math.floor(cols / 4))) * 6,
      w: Math.min(w.w, cols),
    }));
  function change(next: Widget[]) {
    if (JSON.stringify(next) === JSON.stringify(widgets)) return;
    dirtyLayout.current = true;
    setHistory((h) => [...h.slice(-29), structuredClone({ ...layouts, [breakpoint]: widgets })]);
    setFuture([]);
    setLayouts({ ...layouts, [breakpoint]: next });
  }
  function updateLayout(layout: Layout) {
    if (!editing) return;
    change(
      widgets.map((w) => {
        const item = layout.find((l) => l.i === w.instanceId);
        return item ? { ...w, x: item.x, y: item.y, w: item.w, h: item.h } : w;
      }),
    );
  }
  async function save() {
    setBusy(true);
    const saved = { ...layouts, [breakpoint]: widgets };
    try {
      await call('dashboard_save', { layouts: saved });
      await client.cancelQueries({ queryKey: ['dashboard'] });
      dirtyLayout.current = false;
      client.setQueryData(['dashboard'], saved);
      setToolsOpen(false);
      notify('主页布局已保存');
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  function undo() {
    const last = history.at(-1);
    if (last) {
      dirtyLayout.current = true;
      setFuture((v) => [...v, layouts]);
      setLayouts(last);
      setHistory((v) => v.slice(0, -1));
    }
  }
  function redo() {
    const last = future.at(-1);
    if (last) {
      dirtyLayout.current = true;
      setHistory((v) => [...v, layouts]);
      setLayouts(last);
      setFuture((v) => v.slice(0, -1));
    }
  }
  useEffect(() => {
    if (!editing) return;
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [editing, history, future, layouts]);
  const now = new Date();
  return (
    <>
      <PageHeader
        title="主页"
        actionMenu={{
          label: '主页',
          open: toolsOpen,
          onOpenChange: setToolsOpen,
        }}
        actions={
          <>
            <Button
              aria-label="撤销"
              title="撤销（Ctrl+Z）"
              disabled={!history.length}
              onClick={undo}
            >
              <Undo2 size={15} />
            </Button>
            <Button
              aria-label="重做"
              title="重做（Ctrl+Shift+Z）"
              disabled={!future.length}
              onClick={redo}
            >
              <Redo2 size={15} />
            </Button>
            <Button
              onClick={() => {
                change(
                  makeDefault().map((w) => ({
                    ...w,
                    w: Math.min(w.w, cols),
                    x: Math.min(w.x, Math.max(0, cols - Math.min(w.w, cols))),
                  })),
                );
              }}
            >
              <RotateCcw size={14} />
              重置
            </Button>
            <Button onClick={() => setPicker(true)}>
              <Plus size={15} />
              添加组件
            </Button>
            <Button variant="primary" busy={busy} onClick={save}>
              <Save size={16} />
              保存布局
            </Button>
          </>
        }
      />
      <div className="welcome-banner">
        <div>
          <h2>
            {now.getHours() < 12 ? '早上好' : now.getHours() < 18 ? '下午好' : '晚上好'}
            ，今天也井然有序。
          </h2>
          <p>留一点时间给重要的事，也留一点空间给新的想法。</p>
        </div>
      </div>
      <QueryError error={query.error} retry={query.refetch} />
      <div className="section-title">
        <h2>
          我的概览{' '}
          <span style={{ marginLeft: 8, fontSize: 10, fontWeight: 400 }}>一切都在自己的轨道上</span>
        </h2>
        <span>
          {editing ? '拖动标题调整位置 · 拖动右下角调整大小' : `${widgets.length} 个小组件`}
        </span>
      </div>
      <div ref={containerRef} className={`dashboard-grid ${editing ? 'editing' : ''}`}>
        {mounted && (
          <GridLayout
            width={width}
            layout={widgets.map((w) => ({
              i: w.instanceId,
              x: w.x,
              y: w.y,
              w: Math.min(w.w, cols),
              h: w.h,
              minW: Math.min(2, cols),
              minH: 3,
            }))}
            gridConfig={{ cols, rowHeight: 32, margin: [16, 16], containerPadding: [0, 0] }}
            dragConfig={{ enabled: editing, handle: '.widget-drag' }}
            resizeConfig={{ enabled: editing, handles: ['se'] }}
            onDragStop={updateLayout}
            onResizeStop={updateLayout}
          >
            {widgets.map((w) => {
              const d = definitions.find((d) => d.id === w.widgetId);
              const enabled =
                !plugins.isSuccess || plugins.data.some((p) => p.id === w.pluginId && p.enabled);
              const Icon = d?.icon || LayoutGrid;
              return (
                <section key={w.instanceId} className="widget">
                  <header className={`widget-heading ${editing ? 'widget-drag' : ''}`}>
                    {editing ? <GripVertical size={14} /> : <Icon size={15} />}
                    <h3>{String(w.settings.title || d?.title || w.widgetId)}</h3>
                    {editing ? (
                      <>
                        <Button
                          variant="ghost"
                          aria-label="复制组件"
                          onClick={() =>
                            change([
                              ...widgets,
                              {
                                ...structuredClone(w),
                                instanceId: crypto.randomUUID(),
                                y: Math.max(...widgets.map((i) => i.y + i.h)),
                              },
                            ])
                          }
                        >
                          <Copy size={12} />
                        </Button>
                        <Button
                          variant="ghost"
                          aria-label="组件设置"
                          onClick={() => setConfigured(w)}
                        >
                          <Settings2 size={12} />
                        </Button>
                        <Button
                          variant="ghost"
                          aria-label="删除组件"
                          onClick={() =>
                            change(widgets.filter((i) => i.instanceId !== w.instanceId))
                          }
                        >
                          <Trash2 size={12} />
                        </Button>
                      </>
                    ) : (
                      <span className="widget-tag">
                        {w.pluginId.split('.').at(-1)?.toUpperCase()}
                      </span>
                    )}
                  </header>
                  <div className="widget-body">
                    {enabled ? (
                      w.pluginId.startsWith('official.') ? (
                        (() => {
                          const installed = plugins.data?.find(
                            (plugin) => plugin.id === w.pluginId,
                          );
                          const entry = packagedOfficialUi(installed);
                          return entry && installed ? (
                            <OfficialPluginSurface
                              key={w.instanceId + installed.version}
                              id={w.pluginId}
                              entry={entry}
                              version={installed.version}
                              widget={w}
                            />
                          ) : LegacyWidget ? (
                            <Suspense>
                              <LegacyWidget widget={w} />
                            </Suspense>
                          ) : (
                            <div className="widget-empty">插件不可用</div>
                          );
                        })()
                      ) : (
                        <PluginWidget
                          pluginId={w.pluginId}
                          entrypoint={d?.entrypoint || 'render'}
                        />
                      )
                    ) : (
                      <div className="widget-empty">
                        插件不可用<Link to="/settings?section=plugins">前往插件管理</Link>
                      </div>
                    )}
                  </div>
                </section>
              );
            })}
          </GridLayout>
        )}
        {!widgets.length && (
          <div className="widget-empty" style={{ padding: 60 }}>
            主页由你定义
            <Button
              onClick={() => {
                setToolsOpen(true);
                setPicker(true);
              }}
            >
              添加第一个组件
            </Button>
          </div>
        )}
      </div>
      <footer className="dashboard-footer">
        <span>✦ 你的数据，安心保存在本机</span>
        <span>Islune · 星序</span>
      </footer>
      <Dialog
        open={picker}
        onOpenChange={setPicker}
        title="添加小组件"
        description="为主页选择你需要的信息，同一组件可以添加多次。"
      >
        <div className="widget-picker">
          {definitions
            .filter(
              (d) =>
                !plugins.isSuccess || plugins.data.some((p) => p.id === d.pluginId && p.enabled),
            )
            .map((d) => (
              <Button
                variant="ghost"
                className="widget-option"
                key={d.id}
                onClick={() => {
                  change([
                    ...widgets,
                    {
                      instanceId: crypto.randomUUID(),
                      widgetId: d.id,
                      pluginId: d.pluginId,
                      x: 0,
                      y: widgets.length ? Math.max(...widgets.map((w) => w.y + w.h)) : 0,
                      w: Math.min(d.w, cols),
                      h: d.h,
                      settings: {},
                    },
                  ]);
                  setPicker(false);
                }}
              >
                <d.icon size={20} />
                <div>
                  {d.title}
                  <small>{d.description}</small>
                </div>
              </Button>
            ))}
        </div>
      </Dialog>
      <Dialog
        open={!!configured}
        onOpenChange={(v) => {
          if (!v) setConfigured(null);
        }}
        title="组件设置"
      >
        {configured && configuredEntry && configuredPlugin ? (
          <OfficialPluginSurface
            id={configured.pluginId}
            entry={configuredEntry}
            version={configuredPlugin.version}
            widget={configured}
            configureWidget
            onWidgetSettings={(settings) => setConfigured((item) => item && { ...item, settings })}
          />
        ) : (
          configured &&
          LegacyWidgetSettings && (
            <Suspense>
              <LegacyWidgetSettings
                widget={configured}
                onChange={(settings) => setConfigured({ ...configured, settings })}
              />
            </Suspense>
          )
        )}
        <DialogFooter>
          <Button
            variant="primary"
            onClick={() => {
              if (configured)
                change(
                  widgets.map((w) => (w.instanceId === configured.instanceId ? configured : w)),
                );
              setConfigured(null);
            }}
          >
            应用
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
