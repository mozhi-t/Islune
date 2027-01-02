import {
  Button,
  Dialog,
  DialogFooter,
  Field,
  IconButton,
  Input,
  Loading,
  QueryError,
  confirmDialog,
} from '@islune/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  LayoutGrid,
  Pencil,
  Plus,
  Redo2,
  RotateCcw,
  Settings2,
  Undo2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useContainerWidth } from 'react-grid-layout';
import { MobileGrid } from './MobileGrid';
import { useLaunchReady } from './MobileLaunch';
import { prepareCardDissolve } from '../../desktop/src/app/card-particles';
import '@islune/ui/recipes/pages-dashboard.css';
import type { Json } from '@islune/plugin-protocol';
import { PluginWidget } from '../../desktop/src/components/DeclarativePlugin';
import { DashboardActive, SystemWidget } from '../../desktop/src/pages/dashboard/SystemWidget';
import { PersonalDialog } from '../../desktop/src/pages/dashboard/PersonalWidgets';
import { WidgetPicker } from '../../desktop/src/pages/dashboard/WidgetPicker';
import {
  catalog,
  definition,
  sized,
  system,
  type Definition,
  type Layouts,
  type Widget,
} from '../../desktop/src/pages/dashboard/layout';
import { photoSession } from '../../desktop/src/pages/dashboard/photos';
import { registerSave } from '../../desktop/src/services/autosave';
import { call, localId, type WidgetDefinition } from './api';
import { PluginIcon } from './Navigation';
import { HomeTools, type HomeActions } from './HomeTools';
import { MobileWidget } from './MobileWidget';
import {
  gridVersion,
  initialLayout,
  insert,
  layoutFor,
  limits,
  readLayouts,
  type Orientation,
} from './layout';

type Draft = { present: Layouts; undo: Layouts[]; redo: Layouts[] };
type WidgetDialog = { orientation: Orientation } & (
  { kind: 'picker'; item?: Widget } | { kind: 'settings' | 'personal'; item: Widget }
);
const queryKey = ['mobile-dashboard'];
const personal = (item: Widget) =>
  item.pluginId === system && ['text', 'photo'].includes(item.widgetId);

export function Dashboard({
  definitions: contributions,
  pluginRevision,
  ready,
  active,
  suspended,
  covered,
  onRoute,
  tools,
}: {
  definitions: WidgetDefinition[];
  pluginRevision: number;
  ready: boolean;
  active: boolean;
  suspended: boolean;
  covered: number;
  onRoute: (value: string, owner: string) => void;
  tools: HomeActions;
}) {
  const { plugins, notify, manage, openResource, setInbox } = tools;
  const layouts = useQuery({
    queryKey,
    queryFn: async () => (await call<unknown>('dashboard_load')) ?? {},
    staleTime: Infinity,
  });
  useLaunchReady(active && ready && !layouts.isPending);
  const client = useQueryClient();
  const { width, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true });
  const [wide, setWide] = useState(() => matchMedia('(orientation: landscape)').matches);
  const [draft, setDraft] = useState<Draft>();
  const [dialog, setDialog] = useState<WidgetDialog>();
  const picker = dialog?.kind === 'picker';
  const replace = picker ? dialog.item : undefined;
  const configured = dialog?.kind === 'settings' ? dialog.item : undefined;
  const editor = dialog?.kind === 'personal' ? dialog.item : undefined;
  const [saving, setSaving] = useState(false);

  const [session] = useState(photoSession);
  const pending = useRef<Promise<void> | null>(null);
  // Rotating or opening the keyboard must not redirect a pending edit to the other grid.
  const breakpoint = dialog?.orientation ?? (wide && width >= 460 ? 'landscape' : 'portrait');
  const pick = () => setDialog({ kind: 'picker', orientation: breakpoint });
  const definitions = useMemo(
    () => catalog(contributions, plugins, limits(breakpoint)),
    [contributions, plugins, breakpoint],
  );
  // The layout can arrive before the plugin catalog. Apply the same size
  // constraints on restore and on edit, including after a plugin update.
  const saved = useMemo(() => readLayouts(layouts.data, definitions), [layouts.data, definitions]);
  const stored = draft?.present ?? saved;
  const editing = !!draft;
  // Stable IDs keep grid gestures, focus and widget queries intact on shell re-renders.
  const generated = useRef<Layouts>({});
  const added = useRef('');
  const widgets =
    stored[breakpoint] ??
    (Object.keys(stored).length
      ? layoutFor(stored, breakpoint, definitions)
      : !ready
        ? []
        : (generated.current[breakpoint] ??
          (generated.current[breakpoint] = initialLayout(breakpoint, definitions))));

  // A new tile often lands below the fold. Only reveal it after the picker
  // (and any personalisation dialog) closes, never on a drag or a refresh.
  useEffect(() => {
    if (dialog || !active || !editing || !added.current) return;
    const frame = requestAnimationFrame(() => {
      const card = containerRef.current?.querySelector(
        '[data-instance-id="' + CSS.escape(added.current) + '"]',
      );
      added.current = '';
      card?.scrollIntoView({
        block: 'nearest',
        behavior: document.documentElement.classList.contains('mobile-reduce-motion')
          ? 'instant'
          : 'smooth',
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [active, dialog, editing, containerRef]);

  useEffect(() => {
    const media = matchMedia('(orientation: landscape)');
    const update = () => setWide(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(
    () =>
      registerSave('mobile-dashboard', async () => {
        await pending.current;
      }),
    [],
  );
  useEffect(() => {
    if (!active || !editing) return;
    const back = (event: Event) => {
      event.preventDefault();
      void cancel();
    };
    window.addEventListener('islune-back', back);
    return () => window.removeEventListener('islune-back', back);
  });
  function edit() {
    setDraft({ present: { ...stored, [breakpoint]: widgets }, undo: [], redo: [] });
  }
  async function cancel() {
    if (saving) return;
    if (
      !draft?.undo.length ||
      (await confirmDialog({
        title: '放弃本次布局更改？',
        description: '主页会恢复到上次保存的布局。',
        confirmLabel: '放弃更改',
      }))
    )
      setDraft(undefined);
  }
  function persist(snapshot: Layouts, finish: boolean) {
    if (pending.current) return;
    setSaving(true);
    const operation = session
      .save(snapshot, Object.values(saved).flat(), { gridVersion })
      .then((result) => {
        client.setQueryData(queryKey, { ...result.layouts, gridVersion });
        for (const id of result.removed)
          client.removeQueries({ queryKey: ['dashboard-image', id] });
        if (finish) {
          setDraft(undefined);
          notify('主页布局已保存');
        }
      })
      .finally(() => {
        pending.current = null;
        setSaving(false);
      });
    pending.current = operation;
    void operation.catch((error: Error) => notify(error.message, 'error'));
  }
  function change(next: Widget[]) {
    if (!draft) {
      persist({ ...stored, [breakpoint]: next }, false);
      return;
    }
    setDraft({
      present: { ...draft.present, [breakpoint]: next },
      undo: [...draft.undo.slice(-29), draft.present],
      redo: [],
    });
  }
  function history(direction: 'undo' | 'redo') {
    const next = draft?.[direction].at(-1);
    if (!draft || !next) return;
    setDraft(
      direction === 'undo'
        ? { present: next, undo: draft.undo.slice(0, -1), redo: [...draft.redo, draft.present] }
        : { present: next, undo: [...draft.undo, draft.present], redo: draft.redo.slice(0, -1) },
    );
  }
  function patch(item: Widget, settings: Widget['settings']) {
    change(
      widgets.map((widget) =>
        widget.instanceId === item.instanceId ? { ...widget, settings } : widget,
      ),
    );
  }
  function add(d: Definition) {
    const old = replace && widgets.find((item) => item.instanceId === replace.instanceId);
    const item: Widget = {
      pluginId: d.pluginId,
      widgetId: d.id,
      instanceId: localId(),
      settings: {},
      x: old?.x ?? 0,
      y: old?.y ?? 0,
      ...sized(old || d, d, limits(breakpoint)),
    };
    change(
      insert(
        widgets.filter((entry) => entry !== old),
        item,
        breakpoint,
        !!old,
      ),
    );
    added.current = item.instanceId;
    setDialog(personal(item) ? { kind: 'personal', item, orientation: breakpoint } : undefined);
    return true;
  }
  const embedded = (item: Widget) =>
    plugins.some(
      (plugin) =>
        plugin.id === item.pluginId && plugin.enabled && plugin.entrypoints.surface === 'embedded',
    );
  const controlsDisabled = saving || !ready || !layouts.isSuccess;
  return (
    <DashboardActive.Provider value={active}>
      <div className="mobile-page mobile-dashboard">
        <header className="mobile-page-heading" data-editing={editing}>
          <h1 className={editing ? 'sr-only' : undefined}>主页</h1>
          <div className="mobile-inline-actions">
            <HomeTools {...tools} editing={editing} />
            {!draft ? (
              <IconButton aria-label="编辑主页" disabled={controlsDisabled} onClick={edit}>
                <Pencil size={19} />
              </IconButton>
            ) : (
              <div className="dashboard-tools" role="group" aria-label="主页编辑操作">
                <span className="sr-only">
                  当前编辑{breakpoint === 'portrait' ? '竖屏' : '横屏'}布局
                </span>
                <IconButton aria-label="取消编辑" disabled={saving} onClick={() => void cancel()}>
                  <X size={20} />
                </IconButton>
                <IconButton
                  aria-label="撤销"
                  disabled={!draft.undo.length || saving}
                  onClick={() => history('undo')}
                >
                  <Undo2 size={19} />
                </IconButton>
                <IconButton
                  aria-label="重做"
                  disabled={!draft.redo.length || saving}
                  onClick={() => history('redo')}
                >
                  <Redo2 size={19} />
                </IconButton>
                <IconButton
                  aria-label="恢复默认布局"
                  disabled={saving}
                  onClick={() => change(initialLayout(breakpoint, definitions))}
                >
                  <RotateCcw size={18} />
                </IconButton>
                <Button aria-label="添加组件" disabled={saving} onClick={pick}>
                  <Plus size={19} />
                  <span>添加组件</span>
                </Button>
                <Button
                  variant="primary"
                  aria-label="完成"
                  busy={saving}
                  onClick={() => persist(draft.present, true)}
                >
                  <Check size={19} />
                  <span>完成</span>
                </Button>
              </div>
            )}
          </div>
        </header>
        <QueryError error={layouts.error} retry={layouts.refetch} />
        {(layouts.isPending || (!ready && !widgets.length)) && <Loading />}
        {ready && layouts.isSuccess && !widgets.length && (
          <section className="mobile-empty dashboard-empty">
            <LayoutGrid size={29} />
            <h2>添加第一个小组件</h2>
            <Button
              variant="primary"
              onClick={() => {
                if (!draft) edit();
                pick();
              }}
            >
              添加组件
            </Button>
            <Button variant="ghost" onClick={manage}>
              管理插件
            </Button>
          </section>
        )}
        <div ref={containerRef} className={'mobile-grid' + (editing ? ' is-editing' : '')}>
          {mounted && width > 0 && layouts.isSuccess && !!widgets.length && (
            <MobileGrid
              width={width}
              orientation={breakpoint}
              items={widgets}
              definitions={definitions}
              editing={editing}
              disabled={controlsDisabled || suspended || !active || !!dialog}
              enter={edit}
              commit={change}
            >
              {(widget) => {
                const d = definition(definitions, widget);
                const title = String(widget.settings.title || d?.title || widget.widgetId);
                const builtin = widget.pluginId === system;
                return (
                  <>
                    {editing && (
                      <header>
                        <IconButton
                          aria-label={'配置' + title}
                          onClick={() =>
                            setDialog({ kind: 'settings', item: widget, orientation: breakpoint })
                          }
                        >
                          <Settings2 size={18} />
                        </IconButton>
                      </header>
                    )}
                    <div className="tile-content" inert={editing}>
                      {builtin ? (
                        <SystemWidget
                          id={widget.widgetId}
                          item={widget}
                          update={(settings) => patch(widget, settings)}
                          open={() => setInbox(true)}
                        />
                      ) : d ? (
                        <>
                          <Button
                            className="mobile-widget-title"
                            variant="ghost"
                            onClick={() => openResource(widget.pluginId)}
                          >
                            <PluginIcon name={d.icon} size={16} />
                            {title}
                          </Button>
                          <div className="mobile-widget-content" key={pluginRevision}>
                            {embedded(widget) ? (
                              <>
                                <MobileWidget
                                  item={widget}
                                  active={active && !suspended && !editing}
                                  covered={covered}
                                  onRoute={(value) => onRoute(value, widget.pluginId)}
                                />
                                {editing && (
                                  <div className="mobile-widget-preview">
                                    <PluginIcon name={d.icon} size={28} />
                                  </div>
                                )}
                              </>
                            ) : (
                              <PluginWidget
                                pluginId={widget.pluginId}
                                entrypoint={d.entrypoint}
                                backgroundWidget={!active}
                                payload={
                                  {
                                    widgetId: widget.widgetId,
                                    instanceId: widget.instanceId,
                                    settings: widget.settings,
                                    w: widget.w,
                                    h: widget.h,
                                  } as Json
                                }
                              />
                            )}
                          </div>
                        </>
                      ) : (
                        <Button variant="ghost" onClick={manage}>
                          {ready ? '插件未启用，前往管理' : '正在读取插件…'}
                        </Button>
                      )}
                    </div>
                  </>
                );
              }}
            </MobileGrid>
          )}
        </div>
        {picker && (
          <WidgetPicker
            definitions={definitions}
            replace={!!replace}
            onChoose={add}
            close={() => setDialog(undefined)}
          />
        )}
        {editor && (
          <PersonalDialog
            item={editor}
            apply={(settings) => {
              patch(editor, settings);
              setDialog(undefined);
            }}
            close={() => setDialog(undefined)}
          />
        )}
        {configured && (
          <Dialog
            open
            title={'配置' + (definition(definitions, configured)?.title || '组件')}
            onOpenChange={(v) => {
              if (!v) setDialog(undefined);
            }}
          >
            {configured.pluginId !== system &&
              (embedded(configured) ? (
                <MobileWidget
                  key={configured.instanceId + ':' + pluginRevision}
                  item={configured}
                  active={active}
                  covered={covered}
                  update={(settings) =>
                    setDialog((previous) =>
                      previous?.kind === 'settings' &&
                      previous.item.instanceId === configured.instanceId
                        ? { ...previous, item: { ...previous.item, settings } }
                        : previous,
                    )
                  }
                />
              ) : (
                <Field label="组件标题">
                  <Input
                    maxLength={60}
                    value={String(configured.settings.title ?? '')}
                    onChange={(e) =>
                      setDialog({
                        kind: 'settings',
                        orientation: breakpoint,
                        item: {
                          ...configured,
                          settings: { ...configured.settings, title: e.target.value },
                        },
                      })
                    }
                  />
                </Field>
              ))}
            <div className="mobile-widget-actions">
              {personal(configured) && (
                <Button
                  onClick={() => {
                    setDialog({ kind: 'personal', item: configured, orientation: breakpoint });
                  }}
                >
                  编辑内容
                </Button>
              )}
              <Button
                onClick={() => {
                  change(insert(widgets, { ...configured, instanceId: localId() }, breakpoint));
                  setDialog(undefined);
                }}
              >
                复制组件
              </Button>
              <Button
                onClick={() => {
                  setDialog({ kind: 'picker', item: configured, orientation: breakpoint });
                }}
              >
                替换组件
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const tile = containerRef.current?.querySelector<HTMLElement>(
                    '[data-instance-id="' + CSS.escape(configured.instanceId) + '"]',
                  );
                  if (tile) prepareCardDissolve(tile)?.();
                  change(widgets.filter((widget) => widget.instanceId !== configured.instanceId));
                  setDialog(undefined);
                }}
              >
                移除组件
              </Button>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDialog(undefined)}>
                关闭
              </Button>
              {configured.pluginId !== system && (
                <Button
                  variant="primary"
                  onClick={() => {
                    patch(configured, configured.settings);
                    setDialog(undefined);
                  }}
                >
                  应用
                </Button>
              )}
            </DialogFooter>
          </Dialog>
        )}
      </div>
    </DashboardActive.Provider>
  );
}
