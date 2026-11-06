import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type CSSProperties,
  type FormEvent,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { AnimatePresence, motion, useIsPresent, type Variants } from 'motion/react';
import {
  CalendarDays,
  CalendarRange,
  CheckCheck,
  ChevronDown,
  Folder,
  Inbox,
  ListTodo,
  Menu,
  Pin,
  Plus,
  Repeat2,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  Button,
  Checkbox,
  Empty,
  Field,
  Separator,
  ColorPicker,
  ColorArea,
  ColorSlider,
  ColorField,
  ColorSwatch,
  Label,
  I18nProvider,
  Input,
  Sheet,
} from '@islune/ui';
import { Loading, QueryError } from '../../components/QueryState';
import { db, jsonArray, number, settings, text, type Row } from '../../services/core';
import {
  performTaskAction,
  taskListPlugin as plugin,
  taskRequest,
  undoTask,
  type TaskFeed,
} from '../../services/task-list';
import { useAppStore } from '../../stores/app';
import { validateRule } from './model';
import { TaskForm } from './TaskForm';
import { TaskMenu, CategoryMenu } from './TaskMenus';
import { TaskHeadingTitle } from './TaskHeadingTitle';
import {
  dateOf,
  dayInZone,
  draftOf,
  draftValues,
  groupsOf,
  labelDate,
  matches,
  newDraft,
  overdue,
  priorities,
  shiftDay,
  type Draft,
  type View,
} from './task-model';
import './task-list.css';

const easeOut = [0.23, 1, 0.32, 1] as const;
const easeInOut = [0.77, 0, 0.175, 1] as const;
const exitDuration = 0.18;
const fadeOut = { opacity: 0, transition: { duration: exitDuration, ease: easeOut } };
const reducedFadeOut = { opacity: 0, transition: { duration: 0.12, ease: easeOut } };
const rowTransition = { layout: { duration: 0.19, ease: easeInOut } };
const reducedMotionQuery = '(prefers-reduced-motion: reduce)';

function subscribeReducedMotion(onChange: () => void) {
  const media = window.matchMedia(reducedMotionQuery);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function prefersReducedMotion() {
  return window.matchMedia(reducedMotionQuery).matches;
}

function TaskPresenceRow(props: ComponentProps<typeof motion.div>) {
  const present = useIsPresent();
  return <motion.div {...props} inert={!present} />;
}

export default function TaskList() {
  const client = useQueryClient(),
    notify = useAppStore((s) => s.notify);
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<View>('all'),
    [sidebar, setSidebar] = useState(false);
  const content = useRef<HTMLElement>(null);
  const previousView = useRef(view);
  const [open, setOpen] = useState(false),
    [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false),
    [failure, setFailure] = useState('');
  const [editing, setEditing] = useState<string | null>(null),
    [inline, setInline] = useState('');
  const cancelled = useRef(false),
    pending = useRef(new Set<string>());
  const [category, setCategory] = useState<{ id?: string; name: string; color: string } | null>(
    null,
  );
  const [clock, setClock] = useState(Date.now());
  const accessibility = useQuery({
    queryKey: ['preferences'],
    queryFn: () => settings.get<{ reduceMotion?: boolean }>('ui.preferences'),
  });
  const systemReducedMotion = useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion);
  const reduce = systemReducedMotion || !!accessibility.data?.reduceMotion;
  const feed = useQuery({
    queryKey: ['records', plugin, 'feed'],
    queryFn: () => taskRequest<TaskFeed>('list'),
  });
  const prefs = useQuery({
    queryKey: ['general.preferences'],
    queryFn: () => settings.get<{ timezone?: string }>('general.preferences'),
  });
  const zone = prefs.data?.timezone || 'Asia/Shanghai',
    today = dayInZone(zone, new Date(clock));
  const tasks = feed.data?.tasks ?? [],
    categories = feed.data?.categories ?? [],
    active = tasks.filter((r) => !r.deleted_at && !number(r, 'completed'));
  const completedIds = new Set(
    tasks.filter((r) => !r.deleted_at && number(r, 'completed')).map((r) => r.id),
  );
  const groups = groupsOf(tasks, view, today, clock);
  const hasVisibleTasks = !feed.isPending && !feed.error && groups.length > 0;
  useLayoutEffect(() => {
    const changed = previousView.current !== view;
    previousView.current = view;
    const pane = content.current;
    if (!changed || !hasVisibleTasks || reduce || !pane) return;

    const easing = getComputedStyle(pane).getPropertyValue('--ease-out').trim() || 'ease-out';
    const animations = Array.from(
      pane.querySelectorAll(':scope > :is(.task-groups, .task-trash-policy)'),
      (section) =>
        section.animate(
          [
            { opacity: 0.5, transform: 'translateY(14px)', filter: 'blur(4px)' },
            { opacity: 1, transform: 'translateY(0)', filter: 'blur(0px)' },
          ],
          { duration: 240, easing },
        ),
    );
    return () => animations.forEach((animation) => animation.cancel());
  }, [view, hasVisibleTasks, reduce]);
  const refresh = () => {
    for (const key of ['records', 'search', 'plugin-widget'])
      void client.invalidateQueries({ queryKey: [key] });
  };
  useEffect(() => {
    const changed = () => {
      refresh();
      setClock(Date.now());
    };
    const timer = setInterval(() => setClock(Date.now()), 30_000);
    const key = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'z' &&
        !(e.target as HTMLElement).closest(
          'input,textarea,[contenteditable="true"],[role="dialog"]',
        )
      ) {
        e.preventDefault();
        void undoTask();
      }
    };
    window.addEventListener('task-list-changed', changed);
    window.addEventListener('focus', changed);
    window.addEventListener('keydown', key);
    return () => {
      clearInterval(timer);
      window.removeEventListener('task-list-changed', changed);
      window.removeEventListener('focus', changed);
      window.removeEventListener('keydown', key);
    };
  }, []);
  useEffect(() => {
    let alive = true;
    void settings
      .get<Draft>('draft.task-list')
      .then((d) => {
        if (alive && d && !d.id) setDraft(d);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (draft && !draft.id) {
      const timer = setTimeout(
        () => void settings.set('draft.task-list', draft).catch(() => {}),
        300,
      );
      return () => clearTimeout(timer);
    }
  }, [draft]);
  const focused = useRef<string | null>(null);
  useEffect(() => {
    const id = params.get('id');
    if (!id || focused.current === id || !feed.data) return;
    focused.current = id;
    const target = tasks.find((r) => r.id === id || r.event_id === id);
    if (target) {
      setView(target.deleted_at ? 'trash' : number(target, 'completed') ? 'completed' : 'all');
      requestAnimationFrame(() =>
        document.getElementById(`task-${target.id}`)?.scrollIntoView({ block: 'center' }),
      );
    } else notify('此任务不存在或已永久删除', 'error');
  }, [feed.data, params]);
  function navigate(v: View) {
    setView(v);
    setSidebar(false);
    if (params.has('id') || params.has('date')) setParams({});
  }
  const title =
    view === 'all'
      ? '所有任务'
      : view === 'today'
        ? '今天任务'
        : view === 'week'
          ? '近7天任务'
          : view === 'completed'
            ? '已完成'
            : view === 'trash'
              ? '回收站'
              : String(categories.find((r) => r.id === view.slice(9))?.name || '未分类');
  function edit(row: Row) {
    setDraft(
      draftOf(
        row,
        feed.data?.series.find((s) => s.id === row.series_id),
      ),
    );
    setFailure('');
    setOpen(true);
  }
  function create() {
    if (!draft || draft.id)
      setDraft(newDraft(zone, view.startsWith('category:') ? view.slice(9) : ''));
    setFailure('');
    setOpen(true);
  }
  async function patch(row: Row, values: Record<string, unknown>) {
    try {
      await taskRequest('save', { id: row.id, expectedVersion: row.version, values });
      refresh();
      return true;
    } catch (e) {
      notify((e as Error).message, 'error');
      return false;
    }
  }
  async function act(row: Row, kind: 'complete' | 'delete') {
    if (pending.current.has(row.id)) return;
    pending.current.add(row.id);
    await client.cancelQueries({ queryKey: ['records', plugin, 'feed'] });
    client.setQueryData<TaskFeed>(['records', plugin, 'feed'], (old) =>
      old
        ? {
            ...old,
            tasks: old.tasks.map((t) =>
              t.id === row.id
                ? {
                    ...t,
                    ...(kind === 'complete'
                      ? { completed: 1 }
                      : { deleted_at: new Date().toISOString() }),
                  }
                : t,
            ),
          }
        : old,
    );
    try {
      await performTaskAction(row, kind);
    } catch (e) {
      client.setQueryData<TaskFeed>(['records', plugin, 'feed'], (old) =>
        old ? { ...old, tasks: old.tasks.map((t) => (t.id === row.id ? row : t)) } : old,
      );
      notify((e as Error).message, 'error');
    } finally {
      pending.current.delete(row.id);
      refresh();
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    setFailure('');
    try {
      if (!draft.title.trim()) throw new Error('请填写任务描述');
      if ((draft.notify || (draft.repeat && !draft.seriesId)) && !draft.date)
        throw new Error('开启通知或重复前请先设置日期');
      if (draft.notify && !draft.offsets.length) throw new Error('请选择至少一个提醒时间');
      if (draft.repeat && !draft.seriesId) validateRule(draft.rule);
      await taskRequest('save', {
        id: draft.id,
        expectedVersion: draft.version,
        values: draftValues(draft),
        repeatRule: draft.repeat && !draft.seriesId ? draft.rule : undefined,
      });
      setOpen(false);
      setDraft(null);
      void settings.set('draft.task-list', null).catch(() => {});
      refresh();
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function seriesAction(stop: boolean) {
    if (!draft?.seriesId) return;
    setBusy(true);
    setFailure('');
    try {
      await taskRequest(stop ? 'stopSeries' : 'updateSeries', {
        id: draft.seriesId,
        after: draft.occurrence,
        values: draftValues(draft),
        repeatRule: draft.rule,
      });
      setOpen(false);
      setDraft(null);
      refresh();
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function saveCategory(e: FormEvent) {
    e.preventDefault();
    if (!category?.name.trim()) return;
    setBusy(true);
    setFailure('');
    try {
      const v = { name: category.name.trim(), color: category.color };
      if (category.id) await db.update(plugin, 'categories', category.id, v);
      else await db.insert(plugin, 'categories', v);
      setCategory(null);
      refresh();
    } catch (e) {
      setFailure((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const nav = (v: View, label: string, Icon: typeof ListTodo) => (
    <Button
      variant="ghost"
      className={`task-nav ${view === v ? 'selected' : ''}`}
      aria-current={view === v ? 'page' : undefined}
      onClick={() => navigate(v)}
    >
      <Icon size={17} />
      <span>{label}</span>
      <small>
        {v === 'trash'
          ? tasks.filter((r) => r.deleted_at).length || ''
          : v === 'completed'
            ? tasks.filter((r) => !r.deleted_at && number(r, 'completed')).length || ''
            : active.filter((r) => matches(r, v, today)).length || ''}
      </small>
    </Button>
  );
  return (
    <I18nProvider locale="zh-CN">
      <div className={`task-list-page ${sidebar ? 'sidebar-open' : ''}`}>
        {sidebar && (
          <button
            className="task-sidebar-scrim"
            aria-label="关闭分类导航"
            onClick={() => setSidebar(false)}
          />
        )}
        <aside className="task-sidebar" aria-label="任务分类导航">
          <div className="task-sidebar-top">
            <ListTodo size={19} />
            <strong>任务清单</strong>
          </div>
          <nav>
            {nav('all', '所有任务', Inbox)}
            {nav('today', '今天任务', CalendarDays)}
            {nav('week', '近7天任务', CalendarRange)}
          </nav>
          <Separator className="task-sidebar-divider" />
          <div className="task-category-heading">
            <span>分类</span>
            <Button
              variant="ghost"
              aria-label="新建分类"
              onClick={() => {
                setCategory({ name: '', color: '#086ad8' });
                setFailure('');
              }}
            >
              <Plus size={15} />
            </Button>
          </div>
          <nav className="task-category-nav">
            {nav('category:', '未分类', Folder)}
            {categories.map((c) => (
              <div className="task-category-item" key={c.id}>
                <Button
                  variant="ghost"
                  className={`task-nav ${view === `category:${c.id}` ? 'selected' : ''}`}
                  onClick={() => navigate(`category:${c.id}`)}
                >
                  <Folder size={17} style={{ color: text(c, 'color', '#686b70') }} />
                  <span>{text(c, 'name')}</span>
                  <small>{active.filter((r) => r.project_id === c.id).length || ''}</small>
                </Button>
                <CategoryMenu
                  row={c}
                  edit={() => {
                    setCategory({
                      id: c.id,
                      name: text(c, 'name'),
                      color: text(c, 'color', '#086ad8'),
                    });
                    setFailure('');
                  }}
                  remove={() =>
                    void taskRequest('deleteCategory', { id: c.id })
                      .then(() => {
                        if (view === `category:${c.id}`) setView('all');
                        refresh();
                      })
                      .catch((e) => notify(e.message, 'error'))
                  }
                />
              </div>
            ))}
          </nav>
          <Separator className="task-sidebar-divider" />
          <nav>
            {nav('completed', '已完成', CheckCheck)}
            {nav('trash', '回收站', Trash2)}
          </nav>
        </aside>
        <main ref={content} className="task-content">
          <header className="task-heading">
            <Button
              variant="ghost"
              className="task-sidebar-toggle"
              aria-label="展开分类导航"
              onClick={() => setSidebar((v) => !v)}
            >
              <Menu size={19} />
            </Button>
            <TaskHeadingTitle title={title} reduce={reduce} />
            <span>{groups.reduce((n, [, rows]) => n + rows.length, 0)} 项任务</span>
          </header>
          {view === 'trash' && (
            <p className="task-trash-policy">任务移入回收站30天后自动永久删除，可在到期前还原。</p>
          )}
          {feed.isPending ? (
            <Loading />
          ) : feed.error ? (
            <QueryError error={feed.error} retry={() => void feed.refetch()} />
          ) : (
            <div className="task-groups">
              {!groups.length && (
                <Empty
                  title={
                    view === 'completed'
                      ? '还没有已完成的任务'
                      : view === 'trash'
                        ? '回收站是空的'
                        : '这里没有待办任务'
                  }
                  description={
                    view === 'trash' ? '删除的任务将在这里保留30天' : '点击左下角加号，记下下一件事'
                  }
                />
              )}
              {/* Exits belong to the current view. Navigation renders the next list immediately. */}
              <AnimatePresence key={view} initial={false} custom={completedIds}>
                {groups.flatMap(([key, rows]) => [
                  <motion.h2
                    layout={reduce ? false : 'position'}
                    key={`group:${key}`}
                    className="task-group-heading"
                    animate={{ opacity: 1 }}
                    exit={reduce ? reducedFadeOut : fadeOut}
                    transition={rowTransition}
                  >
                    <ChevronDown size={13} />
                    {key.startsWith('1:')
                      ? labelDate(key.slice(2), today)
                      : key.replace(/^[02]:/, '')}
                    <small>{rows.length}</small>
                  </motion.h2>,
                  ...rows.map((row) => (
                    <TaskPresenceRow
                      layout={reduce ? false : 'position'}
                      key={row.id}
                      id={`task-${row.id}`}
                      className={`task-list-row ${number(row, 'completed') ? 'is-complete' : ''} ${params.get('id') && (params.get('id') === row.id || params.get('id') === row.event_id) ? 'is-focused' : ''}`}
                      style={
                        {
                          '--task-priority': `var(--task-priority-${number(row, 'priority')})`,
                        } as CSSProperties
                      }
                      animate="visible"
                      exit="removed"
                      variants={
                        {
                          visible: { opacity: 1, filter: 'none', transform: 'none' },
                          removed: (completed: Set<string>) => {
                            if (reduce) return reducedFadeOut;
                            if (!completed.has(row.id)) return fadeOut;
                            return {
                              filter: 'blur(4.5px)',
                              transform: ['scale(1)', 'scale(0.2)'],
                              opacity: 0,
                              transition: {
                                filter: { duration: 0.17, ease: 'easeInOut' },
                                transform: { delay: 0.12, duration: 0.22, ease: 'easeInOut' },
                                opacity: { delay: 0.16, duration: 0.18, ease: 'easeInOut' },
                              },
                            };
                          },
                        } satisfies Variants
                      }
                      transition={rowTransition}
                    >
                      <span className="task-guide" aria-hidden="true" />
                      {view === 'trash' ? (
                        <Button
                          variant="ghost"
                          aria-label={`还原 ${text(row, 'title')}`}
                          onClick={() =>
                            void taskRequest('restore', {
                              id: row.id,
                              expectedVersion: row.version,
                            })
                              .then(refresh)
                              .catch((e) => notify(e.message, 'error'))
                          }
                        >
                          <RotateCcw size={16} />
                        </Button>
                      ) : (
                        <Checkbox
                          className="task-checkbox"
                          aria-label={`${number(row, 'completed') ? '标记未完成' : '完成'} ${text(row, 'title')}`}
                          checked={!!number(row, 'completed')}
                          onChange={() =>
                            number(row, 'completed')
                              ? void taskRequest('complete', {
                                  id: row.id,
                                  expectedVersion: row.version,
                                  completed: false,
                                })
                                  .then(refresh)
                                  .catch((e) => notify(e.message, 'error'))
                              : void act(row, 'complete')
                          }
                        />
                      )}
                      <div className="task-list-row-body">
                        {editing === row.id ? (
                          <Input
                            className="task-inline-input"
                            aria-label="编辑任务描述"
                            autoFocus
                            maxLength={300}
                            value={inline}
                            onChange={(e) => setInline(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                cancelled.current = true;
                                setEditing(null);
                              }
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                e.currentTarget.blur();
                              }
                            }}
                            onBlur={() => {
                              if (
                                !cancelled.current &&
                                inline.trim() &&
                                inline.trim() !== text(row, 'title')
                              )
                                void patch(row, { title: inline }).then((saved) => {
                                  if (saved) setEditing(null);
                                });
                              else setEditing(null);
                            }}
                          />
                        ) : (
                          <span
                            className="task-text"
                            title={text(row, 'title')}
                            tabIndex={view === 'trash' ? undefined : 0}
                            onDoubleClick={() => {
                              if (view !== 'trash') {
                                cancelled.current = false;
                                setInline(text(row, 'title'));
                                setEditing(row.id);
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === 'F2') {
                                e.preventDefault();
                                cancelled.current = false;
                                setInline(text(row, 'title'));
                                setEditing(row.id);
                              }
                            }}
                          >
                            {text(row, 'title')}
                          </span>
                        )}
                        <div className="task-list-row-meta">
                          {!!number(row, 'pinned') && <Pin size={12} aria-label="已置顶" />}
                          {!!row.series_id && <Repeat2 size={12} aria-label="重复任务" />}
                          <span className="task-list-row-labels">
                            {String(categories.find((c) => c.id === row.project_id)?.name || '')}
                            {jsonArray(row, 'tags').map((tag) => (
                              <span className="task-tag" key={tag}>
                                {' '}
                                #{tag}
                              </span>
                            ))}
                          </span>
                          {dateOf(row) && (
                            <time className={overdue(row, clock) ? 'overdue' : ''}>
                              {dateOf(row) === today ? '今天' : dateOf(row)}
                              {text(row, 'due_time') && ` ${text(row, 'due_time')}`}
                            </time>
                          )}
                          {view === 'trash' && (
                            <span
                              className="task-trash-countdown"
                              title={`将于 ${new Date(+new Date(text(row, 'deleted_at')) + 30 * 86400000).toLocaleString('zh-CN')} 永久删除`}
                            >
                              剩余{' '}
                              {Math.min(
                                30,
                                Math.max(
                                  0,
                                  Math.ceil(
                                    (+new Date(text(row, 'deleted_at')) + 30 * 86400000 - clock) /
                                      86400000,
                                  ),
                                ),
                              )}{' '}
                              天
                            </span>
                          )}
                        </div>
                      </div>
                      {view !== 'trash' && (
                        <TaskMenu
                          row={row}
                          categories={categories}
                          today={today}
                          patch={(values) => {
                            void patch(row, values);
                          }}
                          edit={(focusTags) => {
                            edit(row);
                            if (focusTags)
                              setTimeout(() => document.getElementById('task-tags')?.focus(), 250);
                          }}
                          remove={() => void act(row, 'delete')}
                        />
                      )}
                    </TaskPresenceRow>
                  )),
                ])}
              </AnimatePresence>
            </div>
          )}
        </main>
        <div className="task-add-slot">
          <Button
            className="task-add"
            variant="primary"
            aria-label="新建任务"
            title="新建任务"
            onClick={create}
          >
            <Plus />
          </Button>
        </div>
        <Sheet
          open={open}
          onOpenChange={(v) => {
            if (!busy) setOpen(v);
          }}
          title={draft?.id ? '编辑任务' : '新建任务'}
          footer={
            <>
              <Button disabled={busy} onClick={() => setOpen(false)}>
                取消
              </Button>
              <Button variant="primary" type="submit" form="task-form" busy={busy}>
                保存任务
              </Button>
            </>
          }
        >
          {draft && (
            <form id="task-form" onSubmit={(e) => void save(e)} className="task-form">
              <TaskForm
                key={draft.id || 'new'}
                draft={draft}
                setDraft={setDraft}
                categories={categories}
                subtasks={feed.data?.subtasks ?? []}
                refresh={refresh}
                seriesAction={(stop) => void seriesAction(stop)}
                busy={busy}
              />
              {failure && (
                <p className="error-text" role="alert">
                  {failure}
                </p>
              )}
            </form>
          )}
        </Sheet>
        <Sheet
          compact
          open={!!category}
          onOpenChange={(v) => {
            if (!v && !busy) setCategory(null);
          }}
          title={category?.id ? '编辑分类' : '新建分类'}
          footer={
            <Button type="submit" form="task-category-form" variant="primary" busy={busy}>
              保存分类
            </Button>
          }
        >
          {category && (
            <form
              id="task-category-form"
              onSubmit={(e) => void saveCategory(e)}
              className="task-form"
            >
              <Field label="分类名称">
                <Input
                  variant="secondary"
                  autoFocus
                  required
                  maxLength={80}
                  value={category.name}
                  onChange={(e) => setCategory({ ...category, name: e.target.value })}
                />
              </Field>
              <ColorPicker
                className="task-category-color"
                value={category.color}
                onChange={(color) => setCategory({ ...category, color: color.toString('hex') })}
              >
                <Label>分类颜色</Label>
                <ColorPicker.Trigger
                  aria-label="选择分类颜色"
                  className="task-category-color-trigger"
                >
                  <ColorSwatch />
                  <Label>{category.color}</Label>
                </ColorPicker.Trigger>
                <ColorPicker.Popover className="task-color-picker" placement="top">
                  <ColorArea
                    colorSpace="hsb"
                    xChannel="saturation"
                    yChannel="brightness"
                    aria-label="分类颜色"
                    className="task-color-area"
                  >
                    <ColorArea.Thumb />
                  </ColorArea>
                  <ColorSlider colorSpace="hsb" channel="hue" aria-label="色相">
                    <ColorSlider.Track>
                      <ColorSlider.Thumb />
                    </ColorSlider.Track>
                  </ColorSlider>
                  <ColorField aria-label="颜色值">
                    <ColorField.Group variant="secondary">
                      <ColorField.Prefix>
                        <ColorSwatch size="xs" />
                      </ColorField.Prefix>
                      <ColorField.Input />
                    </ColorField.Group>
                  </ColorField>
                </ColorPicker.Popover>
              </ColorPicker>
              {failure && (
                <p role="alert" className="error-text">
                  {failure}
                </p>
              )}
            </form>
          )}
        </Sheet>
      </div>
    </I18nProvider>
  );
}
