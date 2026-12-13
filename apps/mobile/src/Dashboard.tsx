import {
  Button,
  Dialog,
  DialogFooter,
  Field,
  IconButton,
  Input,
  Loading,
  QueryError,
} from '@islune/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  GripVertical,
  LayoutGrid,
  Pencil,
  Plus,
  Redo2,
  Settings2,
  Undo2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import GridLayout, { useContainerWidth, type Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import type { Json } from '@workspace/plugin-protocol';
import { PluginWidget } from '../../desktop/src/components/DeclarativePlugin';
import { call, localId, type Notify, type WidgetDefinition } from './api';
import { PluginIcon } from './Navigation';

type Widget = {
  instanceId: string;
  pluginId: string;
  widgetId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  settings: Record<string, Json>;
};
type Layouts = Partial<Record<'portrait' | 'landscape', Widget[]>>;
type Draft = { present: Layouts; undo: Layouts[]; redo: Layouts[] };
const queryKey = ['mobile-dashboard'];
const empty: Widget[] = [];

export function Dashboard({
  definitions,
  ready,
  notify,
  manage,
}: {
  definitions: WidgetDefinition[];
  ready: boolean;
  notify: Notify;
  manage: () => void;
}) {
  const layouts = useQuery({ queryKey, queryFn: () => call<Layouts>('dashboard_load') });
  const client = useQueryClient();
  const { width, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true });
  const [wide, setWide] = useState(() => matchMedia('(orientation: landscape)').matches);
  const [draft, setDraft] = useState<Draft>();
  const [editing, setEditing] = useState(false);
  const [picker, setPicker] = useState(false);
  const [configured, setConfigured] = useState<Widget>();
  const [saving, setSaving] = useState(false);
  const breakpoint = wide && width >= 460 ? 'landscape' : 'portrait';
  const cols = breakpoint === 'landscape' ? 4 : 2;
  const stored = draft?.present ?? layouts.data;
  const widgets = stored?.[breakpoint] ?? empty;

  useEffect(() => {
    const media = matchMedia('(orientation: landscape)');
    const update = () => setWide(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  function change(next: Widget[]) {
    setDraft((before) => {
      const present = before?.present ?? layouts.data ?? {};
      return {
        present: { ...present, [breakpoint]: next },
        undo: [...(before?.undo ?? []).slice(-29), present],
        redo: [],
      };
    });
  }

  function history(direction: 'undo' | 'redo') {
    setDraft((before) => {
      const next = before?.[direction].at(-1);
      if (!before || !next) return before;
      return direction === 'undo'
        ? { present: next, undo: before.undo.slice(0, -1), redo: [...before.redo, before.present] }
        : { present: next, undo: [...before.undo, before.present], redo: before.redo.slice(0, -1) };
    });
  }

  function update(layout: Layout) {
    const next = widgets.map((widget) => {
      const item = layout.find((item) => item.i === widget.instanceId);
      if (!item) return widget;
      const { x, y, w, h } = item;
      return x === widget.x && y === widget.y && w === widget.w && h === widget.h
        ? widget
        : { ...widget, x, y, w, h };
    });
    if (next.some((widget, index) => widget !== widgets[index])) change(next);
  }

  function append(widget: Pick<Widget, 'pluginId' | 'widgetId' | 'w' | 'h' | 'settings'>) {
    const y = widgets.reduce((bottom, item) => Math.max(bottom, item.y + item.h), 0);
    change([
      ...widgets,
      { ...widget, instanceId: localId(), x: 0, y, w: Math.min(cols, widget.w) },
    ]);
  }

  async function save() {
    if (!draft) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      const result = await call<Layouts>('dashboard_save', { layouts: draft.present });
      client.setQueryData(queryKey, result);
      setDraft(undefined);
      setEditing(false);
      notify('主页布局已保存');
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mobile-page dashboard-page">
      <header className="mobile-page-heading">
        <div>
          <h1>主页</h1>
          <p>{editing ? '拖动手柄排列组件，拖动右下角调整大小。' : '仪表盘'}</p>
        </div>
        {!editing && (
          <IconButton
            aria-label="编辑仪表盘"
            disabled={!layouts.isSuccess}
            onClick={() => setEditing(true)}
          >
            <Pencil size={19} />
          </IconButton>
        )}
      </header>
      {editing && (
        <div className="dashboard-tools" aria-label="仪表盘编辑操作">
          <IconButton aria-label="添加组件" disabled={saving} onClick={() => setPicker(true)}>
            <Plus size={20} />
          </IconButton>
          <IconButton
            aria-label="撤销"
            disabled={!draft?.undo.length || saving}
            onClick={() => history('undo')}
          >
            <Undo2 size={20} />
          </IconButton>
          <IconButton
            aria-label="重做"
            disabled={!draft?.redo.length || saving}
            onClick={() => history('redo')}
          >
            <Redo2 size={20} />
          </IconButton>
          <Button
            variant="ghost"
            disabled={saving}
            onClick={() => {
              setEditing(false);
              setDraft(undefined);
            }}
          >
            取消
          </Button>
          <Button variant="primary" busy={saving} onClick={() => void save()}>
            <Check size={17} />
            保存
          </Button>
        </div>
      )}
      <QueryError error={layouts.error} retry={layouts.refetch} />
      {layouts.isPending && <Loading />}
      {layouts.isSuccess && widgets.length === 0 && (
        <section className="mobile-empty dashboard-empty">
          <LayoutGrid size={29} aria-hidden="true" />
          <h2>仪表盘空着</h2>
          <p>
            {definitions.length
              ? '把常用的小组件添加到这里。'
              : '安装带有小组件的插件后，就可以布置主页。'}
          </p>
          {ready &&
            (definitions.length ? (
              <Button
                variant="primary"
                onClick={() => {
                  setEditing(true);
                  setPicker(true);
                }}
              >
                <Plus size={17} />
                添加组件
              </Button>
            ) : (
              <Button onClick={manage}>管理插件</Button>
            ))}
        </section>
      )}
      <div ref={containerRef} className={`mobile-grid${editing ? ' is-editing' : ''}`}>
        {mounted && widgets.length > 0 && (
          <GridLayout
            width={width}
            layout={widgets.map((widget) => {
              const definition = definitions.find(
                (item) => item.id === widget.widgetId && item.pluginId === widget.pluginId,
              );
              return {
                i: widget.instanceId,
                x: widget.x,
                y: widget.y,
                w: widget.w,
                h: widget.h,
                minW: Math.min(cols, definition?.minSize?.w ?? 1),
                minH: definition?.minSize?.h ?? 2,
              };
            })}
            gridConfig={{ cols, rowHeight: 49, margin: [12, 12], containerPadding: [0, 0] }}
            dragConfig={{ enabled: editing && !saving, handle: '.widget-grip' }}
            resizeConfig={{ enabled: editing && !saving, handles: ['se'] }}
            onDragStop={update}
            onResizeStop={update}
          >
            {widgets.map((widget) => {
              const definition = definitions.find(
                (item) => item.id === widget.widgetId && item.pluginId === widget.pluginId,
              );
              const title = String(
                widget.settings.title || definition?.name || definition?.title || widget.widgetId,
              );
              return (
                <section className="mobile-widget" key={widget.instanceId}>
                  <header>
                    {editing ? (
                      <span className="widget-grip" aria-label="拖动组件">
                        <GripVertical size={19} />
                      </span>
                    ) : (
                      <PluginIcon name={definition?.icon} size={17} />
                    )}
                    <h3>{title}</h3>
                    {editing && (
                      <IconButton aria-label={`配置${title}`} onClick={() => setConfigured(widget)}>
                        <Settings2 size={17} />
                      </IconButton>
                    )}
                  </header>
                  <div className="mobile-widget-content" inert={editing}>
                    {definition ? (
                      <PluginWidget
                        pluginId={widget.pluginId}
                        entrypoint={definition.entrypoint}
                        payload={{ instanceId: widget.instanceId, settings: widget.settings }}
                      />
                    ) : (
                      <p className="mobile-secondary">{ready ? '插件未启用' : '正在读取插件…'}</p>
                    )}
                  </div>
                </section>
              );
            })}
          </GridLayout>
        )}
      </div>
      <Dialog open={picker} onOpenChange={setPicker} title="添加组件">
        <div className="mobile-picker">
          {definitions.length ? (
            definitions.map((item) => (
              <Button
                key={`${item.pluginId}:${item.id}`}
                onClick={() => {
                  append({
                    pluginId: item.pluginId,
                    widgetId: item.id,
                    w: item.defaultSize?.w ?? cols,
                    h: item.defaultSize?.h ?? 3,
                    settings: {},
                  });
                  setPicker(false);
                }}
              >
                <PluginIcon name={item.icon} size={18} />
                {item.name ?? item.title}
              </Button>
            ))
          ) : (
            <p>当前没有可添加的组件。</p>
          )}
        </div>
      </Dialog>
      <Dialog
        open={!!configured}
        onOpenChange={(open) => {
          if (!open) setConfigured(undefined);
        }}
        title="配置组件"
      >
        {configured && (
          <>
            <Field label="组件标题">
              <Input
                value={String(configured.settings.title ?? '')}
                maxLength={60}
                onChange={(event) =>
                  setConfigured({
                    ...configured,
                    settings: { ...configured.settings, title: event.target.value },
                  })
                }
              />
            </Field>
            <div className="mobile-inline-actions">
              <Button
                onClick={() => {
                  append(configured);
                  setConfigured(undefined);
                }}
              >
                复制组件
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  change(widgets.filter((item) => item.instanceId !== configured.instanceId));
                  setConfigured(undefined);
                }}
              >
                移除组件
              </Button>
            </div>
            <DialogFooter>
              <Button
                variant="primary"
                onClick={() => {
                  change(
                    widgets.map((item) =>
                      item.instanceId === configured.instanceId ? configured : item,
                    ),
                  );
                  setConfigured(undefined);
                }}
              >
                应用
              </Button>
            </DialogFooter>
          </>
        )}
      </Dialog>
    </div>
  );
}
