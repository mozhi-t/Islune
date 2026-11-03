import { Checkbox, Select, Textarea } from '@islune/ui';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  addDays,
  eachDayOfInterval,
  endOfDay,
  endOfWeek,
  format,
  isSameDay,
  startOfDay,
  startOfWeek,
} from 'date-fns';
import {
  CalendarDays,
  ChartColumn,
  CheckCheck,
  ChevronRight,
  Clock3,
  FileText,
  Lightbulb,
  ListTodo,
  Plus,
  RefreshCw,
  Shapes,
  Star,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { Button, Field, Input } from '@islune/ui';
import { useRecords } from '../../hooks/useRecords';
import { useAppStore } from '../../stores/app';
import { call, number, text, type Row } from '../../services/core';
import { occurrences } from '../calendar/model';
import {
  actualSpend,
  billingDates,
  expectedSpend,
  formatMinor,
  monthlyCost,
  type Payment,
  type Service,
} from '../../../../../plugins/official/subscriptions/src/calculations';
import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';

export interface OfficialWidgetInstance {
  widgetId: string;
  pluginId: string;
  settings: Record<string, unknown>;
}
export interface OfficialWidgetDefinition {
  id: string;
  pluginId: string;
  title: string;
  description: string;
  icon: LucideIcon;
  w: number;
  h: number;
}
const define = (
  pluginId: string,
  entries: [string, string, string, LucideIcon, number?][],
): OfficialWidgetDefinition[] =>
  entries.map(([id, title, description, icon, h]) => ({
    id,
    pluginId,
    title,
    description,
    icon,
    w: 4,
    h: h ?? 5,
  }));
export const officialWidgetDefinitions: OfficialWidgetDefinition[] = [
  ...define('official.notes', [
    ['recent-notes', '最近笔记', '继续最近的一段思考', FileText],
    ['favorite-notes', '收藏笔记', '让常用内容触手可及', Star],
    ['quick-note', '快速新建笔记', '直接在主页写下并保存', Plus, 6],
    ['note-preview', '笔记预览', '指定一篇笔记展示正文摘要', FileText, 6],
  ]),
  ...define('official.calendar', [
    ['today-events', '今日日程', '今天的安排与重复日程', CalendarDays, 6],
    ['week-calendar', '本周日历', '一周节奏，一眼清楚', CalendarDays, 6],
    ['today-tasks', '今日待办', '完成今天到期的任务', ListTodo, 6],
    ['upcoming-tasks', '即将截止任务', '为将到的截止日期留出时间', Clock3],
    ['task-progress', '任务完成进度', '查看所有任务的完成比例', CheckCheck],
  ]),
  ...define('official.fragments', [
    ['quick-fragment', '快速记录', '留住一闪而过的念头', Plus, 5],
    ['recent-fragments', '最近笔记', '最近收集的灵感与片段', Lightbulb],
    ['note-count', '笔记总数', '已经记录的碎片笔记', Lightbulb, 4],
    ['random-fragment', '随机回顾', '让旧想法带来新的连接', RefreshCw],
  ]),
  ...define('official.subscriptions', [
    ['monthly-cost', '月度费用', '分别查看实际、预计与等效月均成本', Wallet, 6],
    ['upcoming-bills', '即将扣费', '按真实周期列出接下来的扣费', Clock3, 6],
    ['expiring-services', '即将到期', '关注试用结束与取消截止日期', Clock3],
    ['subscription-count', '订阅数量', '有效、试用与暂停状态一目了然', Wallet, 4],
    ['category-expenses', '分类开销', '按币种查看分类月均成本', ChartColumn, 6],
  ]),
  ...define('official.whiteboard', [
    ['recent-boards', '最近白板', '接着上次的画布继续', Shapes],
    ['favorite-boards', '收藏白板', '把重要的画布放在眼前', Star],
    ['board-preview', '白板预览', '在主页查看指定白板的实际画布', Shapes, 7],
  ]),
];
const aliases: Record<string, string> = {
  'notes.recent': 'recent-notes',
  'notes.favorites': 'favorite-notes',
  'notes.quick': 'quick-note',
  'notes.preview': 'note-preview',
  'calendar.today': 'today-events',
  'calendar.week': 'week-calendar',
  'calendar.tasks': 'today-tasks',
  'calendar.upcoming': 'upcoming-tasks',
  'calendar.progress': 'task-progress',
  'quick-idea': 'quick-fragment',
  'recent-ideas': 'recent-fragments',
  'inbox-count': 'note-count',
  'random-idea': 'random-fragment',
  'ideas.recent': 'recent-fragments',
  'ideas.quick': 'quick-fragment',
  'ideas.inbox': 'note-count',
  'ideas.random': 'random-fragment',
  'fragments.recent': 'recent-fragments',
  'fragments.quick': 'quick-fragment',
  'fragments.inbox': 'note-count',
  'fragments.random': 'random-fragment',
  'subscriptions.cost': 'monthly-cost',
  'subscriptions.upcoming': 'upcoming-bills',
  'subscriptions.expiring': 'expiring-services',
  'subscriptions.count': 'subscription-count',
  'subscriptions.categories': 'category-expenses',
  'whiteboard.recent': 'recent-boards',
  'whiteboard.favorites': 'favorite-boards',
  'whiteboard.preview': 'board-preview',
};
export const canonicalOfficialWidgetId = (id: string) => aliases[id] ?? id;
const limit = (settings: Record<string, unknown>, fallback = 4) =>
  Math.min(12, Math.max(1, Number(settings.limit) || fallback));
const windowDays = (settings: Record<string, unknown>) =>
  Math.min(90, Math.max(1, Number(settings.days) || 14));
const route = (plugin: string) =>
  plugin === 'official.subscriptions' ? '/subscriptions' : `/${plugin.split('.').at(-1)}`;
const sourceLink = (plugin: string, id: string) => `${route(plugin)}?id=${encodeURIComponent(id)}`;

function WidgetEmpty({ children, to }: { children: ReactNode; to: string }) {
  return (
    <div className="widget-empty">
      <p>{children}</p>
      <Link to={to}>
        前往查看 <ChevronRight size={11} />
      </Link>
    </div>
  );
}
function WidgetError({ error, retry }: { error: Error; retry: () => unknown }) {
  return (
    <div className="widget-empty" role="alert">
      <p>{error.message}</p>
      <Button onClick={() => retry()}>重试</Button>
    </div>
  );
}
function WidgetFooter({ to, children = '查看全部' }: { to: string; children?: ReactNode }) {
  return (
    <Link
      className="widget-list-row"
      to={to}
      style={{ marginTop: 7, fontSize: 10, color: 'var(--muted)' }}
    >
      {children}
      <ChevronRight size={11} style={{ marginLeft: 'auto' }} />
    </Link>
  );
}
function RecordList({
  rows,
  pluginId,
  subtitle,
}: {
  rows: Row[];
  pluginId: string;
  subtitle?: (row: Row) => string;
}) {
  return (
    <>
      {rows.map((row) => (
        <Link key={row.id} className="widget-list-row" to={sourceLink(pluginId, row.id)}>
          <div className="note-icon">
            {pluginId === 'official.whiteboard' ? <Shapes size={14} /> : <FileText size={14} />}
          </div>
          <div className="row-main">
            <span>
              {text(row, 'title') ||
                text(row, 'name') ||
                text(row, 'content').slice(0, 40) ||
                '未命名'}
            </span>
            <small>{subtitle ? subtitle(row) : text(row, 'updated_at').slice(0, 10)}</small>
          </div>
          <ChevronRight size={11} />
        </Link>
      ))}
    </>
  );
}
function useCount(pluginId: string, table: string, where: Record<string, unknown> = {}) {
  return useQuery({
    queryKey: ['records', pluginId, table, 'count', where],
    queryFn: () =>
      call<{ count: number }>('database_request', {
        pluginId,
        operation: 'count',
        payload: { table, where },
      }),
  });
}

export function OfficialWidget({ widget }: { widget: OfficialWidgetInstance }) {
  const id = canonicalOfficialWidgetId(widget.widgetId);
  const definition = officialWidgetDefinitions.find(
    (item) => item.id === id && item.pluginId === widget.pluginId,
  );
  if (!definition) return <WidgetEmpty to="/plugins">此官方小组件尚未注册</WidgetEmpty>;
  if (widget.pluginId === 'official.notes')
    return <NotesWidget id={id} settings={widget.settings} />;
  if (widget.pluginId === 'official.calendar')
    return <CalendarWidget id={id} settings={widget.settings} />;
  if (widget.pluginId === 'official.fragments')
    return <FragmentsWidget id={id} settings={widget.settings} />;
  if (widget.pluginId === 'official.subscriptions')
    return <SubscriptionsWidget id={id} settings={widget.settings} />;
  return <WhiteboardWidget id={id} settings={widget.settings} />;
}

function NotesWidget({ id, settings }: { id: string; settings: Record<string, unknown> }) {
  const records = useRecords('official.notes', 'documents', {
    orderBy: 'updated_at',
    descending: true,
    ...(id === 'favorite-notes'
      ? { where: { favorite: 1 } }
      : id === 'note-preview' && settings.resourceId
        ? { where: { id: settings.resourceId } }
        : {}),
  });
  const [content, setContent] = useState('');
  const [saved, setSaved] = useState('');
  if (records.error) return <WidgetError error={records.error} retry={records.refetch} />;
  if (id === 'quick-note') {
    async function submit(event: FormEvent) {
      event.preventDefault();
      const plain = content.trim();
      if (!plain) return;
      try {
        const row = await records.insert.mutateAsync({
          title: plain.split('\n')[0].slice(0, 80),
          content: {
            type: 'doc',
            content: plain.split('\n').map((line) => ({
              type: 'paragraph',
              ...(line ? { content: [{ type: 'text', text: line }] } : {}),
            })),
          },
          plain_text: plain,
        });
        setContent('');
        setSaved(row.id);
      } catch {
        /* hook displays the storage error */
      }
    }
    return (
      <form onSubmit={(event) => void submit(event)}>
        <Textarea
          className="input"
          style={{ resize: 'vertical', minHeight: 92, width: '100%', fontSize: 12 }}
          aria-label="快速笔记内容"
          placeholder="此刻，想记录什么？"
          value={content}
          onChange={(event) => {
            setContent(event.target.value);
            setSaved('');
          }}
        />
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: 9,
          }}
        >
          {saved ? (
            <Link
              to={`/notes?id=${encodeURIComponent(saved)}`}
              style={{ fontSize: 10, color: 'var(--muted)' }}
            >
              已保存 · 打开笔记
            </Link>
          ) : (
            <span className="muted" style={{ fontSize: 10 }}>
              保存在本地 SQLite
            </span>
          )}
          <Button
            type="submit"
            variant="primary"
            busy={records.insert.isPending}
            disabled={!content.trim()}
          >
            <Plus size={12} /> 保存
          </Button>
        </div>
      </form>
    );
  }
  if (records.isPending) return <div className="widget-empty">正在读取笔记…</div>;
  if (!records.rows.length)
    return (
      <WidgetEmpty to="/notes">
        {id === 'note-preview' && settings.resourceId
          ? '所选笔记已删除或不可用'
          : '还没有符合条件的笔记'}
      </WidgetEmpty>
    );
  if (id === 'note-preview') {
    const row = records.rows[0];
    return (
      <Link to={`/notes?id=${encodeURIComponent(row.id)}`}>
        <h4 style={{ fontSize: 13, margin: '3px 0 12px' }}>{text(row, 'title', '未命名笔记')}</h4>
        <p style={{ whiteSpace: 'pre-wrap', fontSize: 12, lineHeight: 1.9, color: 'var(--muted)' }}>
          {text(row, 'plain_text', '这篇笔记还没有正文').slice(0, 1200)}
        </p>
      </Link>
    );
  }
  return (
    <>
      <RecordList rows={records.rows.slice(0, limit(settings))} pluginId="official.notes" />
      <WidgetFooter to="/notes" />
    </>
  );
}

function CalendarWidget({ id, settings }: { id: string; settings: Record<string, unknown> }) {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const [completing, setCompleting] = useState<string | null>(null);
  const isTask = ['today-tasks', 'upcoming-tasks', 'task-progress'].includes(id);
  const table = isTask ? 'tasks' : 'events';
  const records = useRecords('official.calendar', table);
  const total = useCount('official.calendar', 'tasks');
  const complete = useCount('official.calendar', 'tasks', { completed: 1 });
  const today = new Date();
  const start =
    id === 'week-calendar' ? startOfWeek(today, { weekStartsOn: 1 }) : startOfDay(today);
  const end = id === 'week-calendar' ? endOfWeek(today, { weekStartsOn: 1 }) : endOfDay(today);
  const expanded = useMemo(
    () => (isTask ? [] : occurrences(records.rows, start, end)),
    [records.data, isTask, +start, +end],
  );
  if (records.error || (id === 'task-progress' && (total.error || complete.error)))
    return (
      <WidgetError
        error={(records.error || total.error || complete.error)!}
        retry={() => {
          void records.refetch();
          void total.refetch();
          void complete.refetch();
        }}
      />
    );
  if (records.isPending) return <div className="widget-empty">正在读取日程…</div>;
  if (id === 'task-progress' && (total.isPending || complete.isPending))
    return <div className="widget-empty">正在统计任务…</div>;
  if (id === 'task-progress') {
    const count = total.data?.count ?? 0;
    const completed = complete.data?.count ?? 0;
    const progress = count ? Math.round((completed / count) * 100) : 0;
    return (
      <>
        <div className="metric">
          {progress}
          <small>%</small>
        </div>
        <div
          role="progressbar"
          aria-valuenow={progress}
          aria-valuemin={0}
          aria-valuemax={100}
          style={{
            height: 7,
            margin: '15px 0 10px',
            background: 'var(--border)',
            borderRadius: 20,
            overflow: 'hidden',
          }}
        >
          <div style={{ width: `${progress}%`, height: '100%', background: 'var(--accent)' }} />
        </div>
        <p className="metric-caption">
          已完成 {completed} / {count} 项任务
        </p>
        <WidgetFooter to="/calendar">管理待办</WidgetFooter>
      </>
    );
  }
  if (id === 'week-calendar')
    return (
      <>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,minmax(0,1fr))', gap: 3 }}>
          {eachDayOfInterval({ start, end }).map((day) => {
            const items = expanded.filter((event) => isSameDay(event.start, day));
            return (
              <Link
                key={+day}
                to={`/calendar?date=${format(day, 'yyyy-MM-dd')}`}
                style={{
                  padding: '8px 3px',
                  textAlign: 'center',
                  borderRadius: 9,
                  background: isSameDay(day, today) ? 'var(--accent-soft)' : 'transparent',
                }}
              >
                <small style={{ fontSize: 9, color: 'var(--muted)' }}>
                  {['日', '一', '二', '三', '四', '五', '六'][day.getDay()]}
                </small>
                <div style={{ fontSize: 13, margin: '6px 0' }}>{day.getDate()}</div>
                <span
                  style={{
                    display: 'inline-block',
                    height: 5,
                    width: 5,
                    borderRadius: '50%',
                    background: items.length ? 'var(--accent)' : 'var(--border)',
                  }}
                />
              </Link>
            );
          })}
        </div>
        {expanded.slice(0, 3).map((event) => (
          <Link
            key={event.key}
            className="widget-list-row"
            to={`/calendar?id=${encodeURIComponent(event.row.id)}`}
          >
            <span className="time-label">{format(event.start, 'M/d')}</span>
            <span className="row-main">{text(event.row, 'title')}</span>
          </Link>
        ))}
        <WidgetFooter to="/calendar" />
      </>
    );
  if (id === 'today-events') {
    if (!expanded.length) return <WidgetEmpty to="/calendar">今天的日程还是空白</WidgetEmpty>;
    return (
      <>
        {expanded.slice(0, limit(settings)).map((event) => (
          <Link
            className="widget-list-row"
            key={event.key}
            to={`/calendar?id=${encodeURIComponent(event.row.id)}`}
          >
            <span className="time-label">
              {number(event.row, 'all_day')
                ? '全天'
                : event.start < startOfDay(today)
                  ? '进行中'
                  : format(event.start, 'HH:mm')}
            </span>
            <span
              className="color-bar"
              style={{ background: text(event.row, 'color', '#6885bd') }}
            />
            <div className="row-main">
              <span>{text(event.row, 'title')}</span>
              <small>
                {text(event.row, 'location') ||
                  (number(event.row, 'all_day') ? '全天日程' : `至 ${format(event.end, 'HH:mm')}`)}
              </small>
            </div>
          </Link>
        ))}
        <WidgetFooter to="/calendar" />
      </>
    );
  }
  const rows = records.rows
    .filter((row) => {
      const due = new Date(text(row, 'due_at'));
      return (
        !number(row, 'completed') &&
        Number.isFinite(+due) &&
        (id === 'today-tasks'
          ? isSameDay(due, today)
          : due >= startOfDay(today) && due <= endOfDay(addDays(today, windowDays(settings))))
      );
    })
    .sort((a, b) => text(a, 'due_at').localeCompare(text(b, 'due_at')));
  if (!rows.length)
    return (
      <WidgetEmpty to="/calendar">
        {id === 'today-tasks' ? '今天没有到期的待办' : '暂时没有即将到期的任务'}
      </WidgetEmpty>
    );
  return (
    <>
      {rows.slice(0, limit(settings)).map((row) => (
        <div className="widget-list-row" key={row.id}>
          <Checkbox
            aria-label={`完成 ${text(row, 'title')}`}
            className="task-check"
            checked={false}
            disabled={completing === row.id}
            onChange={() => {
              setCompleting(row.id);
              void call('service_request', {
                pluginId: 'official.calendar',
                operation: 'calendar.complete',
                payload: { id: row.id, completed: true },
              })
                .then(() => client.invalidateQueries({ queryKey: ['records'] }))
                .catch((error) => notify((error as Error).message, 'error'))
                .finally(() => setCompleting(null));
            }}
          />
          <Link className="row-main" to={`/calendar?id=${encodeURIComponent(row.id)}`}>
            <span>{text(row, 'title')}</span>
            <small>
              {format(new Date(text(row, 'due_at')), id === 'today-tasks' ? 'HH:mm' : 'M/d HH:mm')}
            </small>
          </Link>
        </div>
      ))}
      <WidgetFooter to="/calendar" />
    </>
  );
}

function FragmentsWidget({ id, settings }: { id: string; settings: Record<string, unknown> }) {
  const records = useRecords('official.fragments', 'items', {
    orderBy: 'updated_at',
    descending: true,
  });
  const count = useCount('official.fragments', 'items');
  const [content, setContent] = useState('');
  const [random, setRandom] = useState(() => Math.floor(Math.random() * 1000000));
  const [saved, setSaved] = useState('');
  if (records.error || (id === 'note-count' && count.error))
    return (
      <WidgetError
        error={(records.error || count.error)!}
        retry={() => {
          void records.refetch();
          void count.refetch();
        }}
      />
    );
  if (id === 'quick-fragment') {
    async function submit(event: FormEvent) {
      event.preventDefault();
      if (!content.trim()) return;
      try {
        const row = await records.insert.mutateAsync({
          content: content.trim(),
          title: content.trim().split('\n')[0].slice(0, 80),
          status: 'inbox',
        });
        setSaved(row.id);
        setContent('');
      } catch {
        /* mutation reports the failure */
      }
    }
    return (
      <form onSubmit={(event) => void submit(event)}>
        <Textarea
          className="input"
          aria-label="快速记录"
          placeholder="记下此刻的想法。"
          style={{ width: '100%', resize: 'vertical', minHeight: 80, fontSize: 12 }}
          value={content}
          onChange={(event) => {
            setContent(event.target.value);
            setSaved('');
          }}
        />
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: 9,
          }}
        >
          {saved ? (
            <Link
              style={{ fontSize: 10, color: 'var(--muted)' }}
              to={`/fragments?id=${encodeURIComponent(saved)}`}
            >
              已收集 · 查看
            </Link>
          ) : (
            <span />
          )}
          <Button
            type="submit"
            variant="primary"
            busy={records.insert.isPending}
            disabled={!content.trim()}
          >
            记录笔记
          </Button>
        </div>
      </form>
    );
  }
  if (id === 'note-count')
    return (
      <>
        <div className="metric">
          {count.isPending ? '…' : (count.data?.count ?? 0)}
          <small> 条</small>
        </div>
        <p className="metric-caption">已经记录的碎片笔记</p>
        <WidgetFooter to="/fragments">查看笔记</WidgetFooter>
      </>
    );
  if (records.isPending) return <div className="widget-empty">正在读取想法…</div>;
  const rows = records.rows;
  if (!rows.length) return <WidgetEmpty to="/fragments">还没有可回顾的想法</WidgetEmpty>;
  if (id === 'random-fragment') {
    const row = rows[random % rows.length];
    return (
      <>
        <Link to={`/fragments?id=${encodeURIComponent(row.id)}`}>
          <div className="idea-preview" style={{ whiteSpace: 'pre-wrap' }}>
            {text(row, 'content').slice(0, 500)}
          </div>
          <small className="muted" style={{ fontSize: 10 }}>
            {text(row, 'created_at').slice(0, 10)}
          </small>
        </Link>
        <Button
          style={{ marginTop: 12 }}
          onClick={() =>
            setRandom(
              (value) => value + 1 + Math.floor(Math.random() * Math.max(1, rows.length - 1)),
            )
          }
        >
          <RefreshCw size={12} /> 换一个
        </Button>
      </>
    );
  }
  return (
    <>
      {rows.slice(0, limit(settings, 3)).map((row) => (
        <Link key={row.id} to={`/fragments?id=${encodeURIComponent(row.id)}`}>
          <div className="idea-preview">{text(row, 'content').slice(0, 160)}</div>
        </Link>
      ))}
      <WidgetFooter to="/fragments" />
    </>
  );
}

function asService(row: Row): Service {
  return {
    id: row.id,
    price_minor: number(row, 'price_minor'),
    currency: text(row, 'currency', 'CNY'),
    billing_cycle: text(row, 'billing_cycle', 'month'),
    billing_interval: number(row, 'billing_interval', 1),
    start_date: text(row, 'start_date'),
    next_billing_date: text(row, 'next_billing_date'),
    status: text(row, 'status', 'active'),
    auto_renew: number(row, 'auto_renew', 1),
    trial_end_date: text(row, 'trial_end_date'),
  };
}
function SubscriptionsWidget({ id, settings }: { id: string; settings: Record<string, unknown> }) {
  const records = useRecords('official.subscriptions', 'services');
  const payments = useRecords('official.subscriptions', 'payments');
  const count = useCount('official.subscriptions', 'services');
  const active = useCount('official.subscriptions', 'services', { status: 'active' });
  const trialCount = records.rows.filter(
    (row) =>
      text(row, 'status') === 'trial' ||
      (text(row, 'status', 'active') === 'active' &&
        text(row, 'trial_end_date') >= format(new Date(), 'yyyy-MM-dd')),
  ).length;
  if (
    records.error ||
    (id === 'monthly-cost' && payments.error) ||
    (id === 'subscription-count' && (count.error || active.error))
  )
    return (
      <WidgetError
        error={(records.error || payments.error || count.error || active.error)!}
        retry={() => {
          void records.refetch();
          void payments.refetch();
          void count.refetch();
          void active.refetch();
        }}
      />
    );
  if (records.isPending) return <div className="widget-empty">正在读取订阅…</div>;
  if (id === 'subscription-count' && (count.isPending || active.isPending))
    return <div className="widget-empty">正在统计订阅…</div>;
  if (id === 'subscription-count')
    return (
      <>
        <div className="metric">
          {count.data?.count ?? 0}
          <small> 项</small>
        </div>
        <p className="metric-caption">
          {active.data?.count ?? 0} 项有效 · {trialCount} 项试用
        </p>
        <WidgetFooter to="/subscriptions">管理订阅</WidgetFooter>
      </>
    );
  const services = records.rows.map(asService);
  const today = format(new Date(), 'yyyy-MM-dd');
  const until = format(addDays(new Date(), windowDays(settings)), 'yyyy-MM-dd');
  const selected = typeof settings.currency === 'string' ? settings.currency : '';
  try {
    if (id === 'monthly-cost') {
      const month = today.slice(0, 7);
      const cost = monthlyCost(services);
      const paymentValues: Payment[] = payments.rows.map((row) => ({
        amount_minor: number(row, 'amount_minor'),
        currency: text(row, 'currency', 'CNY'),
        paid_at: text(row, 'paid_at'),
      }));
      const actual = actualSpend(paymentValues, month);
      const expected = expectedSpend(services, month);
      const currencies = [
        ...new Set([...Object.keys(cost), ...Object.keys(actual), ...Object.keys(expected)]),
      ].filter((currency) => !selected || currency === selected);
      if (!currencies.length)
        return <WidgetEmpty to="/subscriptions">添加订阅后查看月度开销</WidgetEmpty>;
      return (
        <>
          {currencies.slice(0, 3).map((currency) => (
            <div key={currency} style={{ marginBottom: 15 }}>
              <div className="metric" style={{ fontSize: 25 }}>
                {formatMinor(cost[currency] || 0, currency)}
                <small> / 月</small>
              </div>
              <div className="metric-caption">{currency} · 等效月均成本</div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 10,
                  color: 'var(--muted)',
                  marginTop: 9,
                }}
              >
                <span>本月实际 {formatMinor(actual[currency] || 0, currency)}</span>
                <span>预计 {formatMinor(expected[currency] || 0, currency)}</span>
              </div>
            </div>
          ))}
          <WidgetFooter to="/subscriptions">
            {currencies.length > 3 ? `查看全部 ${currencies.length} 种货币` : '费用详情'}
          </WidgetFooter>
        </>
      );
    }
    if (id === 'category-expenses') {
      const currency =
        selected ||
        (records.rows.find((row) => text(row, 'status', 'active') === 'active')
          ?.currency as string) ||
        'CNY';
      const groups = new Map<string, Service[]>();
      for (const row of records.rows.filter(
        (row) =>
          text(row, 'status', 'active') === 'active' && text(row, 'currency', 'CNY') === currency,
      )) {
        const category = text(row, 'category') || '未分类';
        groups.set(category, [...(groups.get(category) || []), asService(row)]);
      }
      const values = [...groups]
        .map(([name, items]) => ({ name, amount: monthlyCost(items)[currency] || 0 }))
        .sort((a, b) => b.amount - a.amount);
      const max = Math.max(1, ...values.map((value) => value.amount));
      if (!values.length)
        return <WidgetEmpty to="/subscriptions">没有此币种的分类支出</WidgetEmpty>;
      return (
        <>
          <div className="metric-caption" style={{ marginBottom: 14 }}>
            {currency} · 分类等效月均成本
          </div>
          {values.slice(0, limit(settings)).map((value) => (
            <div key={value.name} style={{ marginBottom: 12 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 10,
                  marginBottom: 6,
                }}
              >
                <span>{value.name}</span>
                <span>{formatMinor(value.amount, currency)}</span>
              </div>
              <div style={{ height: 5, background: 'var(--border)', borderRadius: 5 }}>
                <div
                  style={{
                    height: '100%',
                    width: `${(value.amount / max) * 100}%`,
                    background: 'var(--accent)',
                    borderRadius: 5,
                  }}
                />
              </div>
            </div>
          ))}
          <WidgetFooter to="/subscriptions" />
        </>
      );
    }
    const upcoming =
      id === 'upcoming-bills'
        ? services
            .flatMap((service) =>
              billingDates(service, today, until).map((date) => ({
                id: `${service.id}:${date}`,
                source: service.id,
                date,
                title: text(
                  records.rows.find((row) => row.id === service.id)!,
                  'name',
                ),
                amount: service.price_minor,
                currency: service.currency,
                label: '扣费',
              })),
            )
            .sort((a, b) => a.date.localeCompare(b.date))
        : records.rows
            .filter((row) => ['active', 'trial'].includes(text(row, 'status', 'active')))
            .map((row) => {
              const dates = [
                { date: text(row, 'trial_end_date'), label: '试用结束' },
                { date: text(row, 'cancel_before_date'), label: '取消截止' },
                { date: text(row, 'next_billing_date'), label: '续期日期' },
              ]
                .filter((item) => item.date >= today)
                .sort((a, b) => a.date.localeCompare(b.date));
              return {
                id: row.id,
                source: row.id,
                date: dates[0]?.date || '',
                title: text(row, 'name'),
                amount: number(row, 'price_minor'),
                currency: text(row, 'currency', 'CNY'),
                label: dates[0]?.label || '到期',
              };
            })
            .filter((row) => row.date >= today && row.date <= until)
            .sort((a, b) => a.date.localeCompare(b.date));
    const rows = upcoming.filter((row) => !selected || row.currency === selected);
    if (!rows.length)
      return (
        <WidgetEmpty to="/subscriptions">
          未来 {windowDays(settings)} 天没有
          {id === 'upcoming-bills' ? '预计扣费' : '即将到期的服务'}
        </WidgetEmpty>
      );
    return (
      <>
        {rows.slice(0, limit(settings)).map((row) => (
          <Link
            className="widget-list-row"
            key={row.id}
            to={`/subscriptions?id=${encodeURIComponent(row.source)}`}
          >
            <div className="row-main">
              <span>{row.title}</span>
              <small>
                {row.date} · {row.label}
              </small>
            </div>
            <span className="money" style={{ fontSize: 11 }}>
              {formatMinor(row.amount, row.currency)}
            </span>
          </Link>
        ))}
        <WidgetFooter to="/subscriptions" />
      </>
    );
  } catch (error) {
    return <WidgetError error={error as Error} retry={records.refetch} />;
  }
}

function WhiteboardWidget({ id, settings }: { id: string; settings: Record<string, unknown> }) {
  const records = useRecords('official.whiteboard', 'boards', {
    orderBy: 'updated_at',
    descending: true,
    ...(id === 'favorite-boards'
      ? { where: { favorite: 1 } }
      : id === 'board-preview' && settings.resourceId
        ? { where: { id: settings.resourceId } }
        : {}),
  });
  if (records.error) return <WidgetError error={records.error} retry={records.refetch} />;
  if (records.isPending) return <div className="widget-empty">正在读取白板…</div>;
  if (!records.rows.length)
    return (
      <WidgetEmpty to="/whiteboard">
        {id === 'board-preview' && settings.resourceId
          ? '所选白板已删除或不可用'
          : '还没有符合条件的白板'}
      </WidgetEmpty>
    );
  if (id === 'board-preview') return <BoardPreview board={records.rows[0]} />;
  return (
    <>
      <RecordList
        rows={records.rows.slice(0, limit(settings))}
        pluginId="official.whiteboard"
        subtitle={(row) =>
          `${Array.isArray(row.elements) ? row.elements.filter((element) => !(element as { isDeleted?: boolean }).isDeleted).length : 0} 个元素 · ${text(row, 'updated_at').slice(0, 10)}`
        }
      />
      <WidgetFooter to="/whiteboard" />
    </>
  );
}

function BoardPreview({ board }: { board: Row }) {
  const [image, setImage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    let objectUrl = '';
    setImage('');
    setError('');
    async function render() {
      const elements = (Array.isArray(board.elements) ? board.elements : []) as ExcalidrawElement[];
      if (!elements.some((element) => !element.isDeleted)) return;
      const stored =
        board.files && typeof board.files === 'object'
          ? (board.files as Record<string, Record<string, unknown>>)
          : {};
      const files: BinaryFiles = {};
      for (const [id, file] of Object.entries(stored)) {
        if (typeof file.attachmentId === 'string') {
          const attachment = await call<{ dataUrl: string }>('service_request', {
            pluginId: 'official.whiteboard',
            operation: 'attachments.read',
            payload: { id: file.attachmentId },
          });
          files[id] = { ...file, dataURL: attachment.dataUrl } as BinaryFiles[string];
        } else if (typeof file.dataURL === 'string')
          files[id] = file as unknown as BinaryFiles[string];
      }
      Object.assign(window, { EXCALIDRAW_ASSET_PATH: '/excalidraw/' });
      const { exportToSvg } = await import('@excalidraw/excalidraw');
      const svg = await exportToSvg({
        elements,
        appState: { ...((board.app_state as Partial<AppState>) ?? {}), exportBackground: true },
        files,
      });
      objectUrl = URL.createObjectURL(
        new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }),
      );
      if (!cancelled) setImage(objectUrl);
      else URL.revokeObjectURL(objectUrl);
    }
    void render().catch((failure) => {
      if (!cancelled) setError((failure as Error).message);
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [board.id, board.version]);
  return (
    <Link
      to={`/whiteboard?id=${encodeURIComponent(board.id)}`}
      style={{ display: 'flex', flexDirection: 'column', height: '100%' }}
    >
      <strong style={{ fontSize: 12 }}>{text(board, 'title', '未命名白板')}</strong>
      {image ? (
        <img
          src={image}
          alt={`${text(board, 'title')}画布预览`}
          style={{
            width: '100%',
            flex: 1,
            minHeight: 80,
            maxHeight: 240,
            objectFit: 'contain',
            marginTop: 12,
            borderRadius: 10,
          }}
        />
      ) : (
        <div className="widget-empty" style={{ minHeight: 90 }}>
          {error ||
            (Array.isArray(board.elements) && board.elements.length
              ? '正在生成实际画布预览…'
              : '这张白板还是空白')}
        </div>
      )}
      <small style={{ fontSize: 10, marginTop: 7, color: 'var(--muted)' }}>
        打开白板 <ChevronRight size={10} />
      </small>
    </Link>
  );
}

export function OfficialWidgetSettings({
  widget,
  onChange,
}: {
  widget: OfficialWidgetInstance;
  onChange: (settings: Record<string, unknown>) => void;
}) {
  const id = canonicalOfficialWidgetId(widget.widgetId);
  const table =
    widget.pluginId === 'official.notes'
      ? 'documents'
      : widget.pluginId === 'official.whiteboard'
        ? 'boards'
        : widget.pluginId === 'official.subscriptions'
          ? 'services'
          : widget.pluginId === 'official.calendar'
            ? 'tasks'
            : 'items';
  const records = useRecords(widget.pluginId, table);
  const settings = widget.settings;
  const update = (key: string, value: unknown) => onChange({ ...settings, [key]: value });
  const preview = id === 'note-preview' || id === 'board-preview';
  const currencies = [...new Set(records.rows.map((row) => text(row, 'currency')).filter(Boolean))];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <Field label="自定义标题">
        <Input
          value={String(settings.title || '')}
          placeholder="使用默认标题"
          onChange={(event) => update('title', event.target.value)}
        />
      </Field>
      {preview && (
        <Field label={id === 'note-preview' ? '选择笔记' : '选择白板'}>
          <Select
            className="input"
            value={String(settings.resourceId || '')}
            onChange={(event) => update('resourceId', event.target.value)}
          >
            <option value="">最近更新的内容</option>
            {records.rows.map((row) => (
              <option key={row.id} value={row.id}>
                {text(row, 'title', '未命名')}
              </option>
            ))}
          </Select>
          {records.error && <small role="alert">{records.error.message}</small>}
        </Field>
      )}
      {![
        'quick-note',
        'quick-fragment',
        'task-progress',
        'note-count',
        'subscription-count',
        'random-fragment',
        'note-preview',
        'board-preview',
        'monthly-cost',
      ].includes(id) && (
        <Field label="显示条目">
          <Input
            type="number"
            min={1}
            max={12}
            value={limit(settings)}
            onChange={(event) =>
              update('limit', Math.min(12, Math.max(1, Number(event.target.value))))
            }
          />
        </Field>
      )}
      {['upcoming-tasks', 'upcoming-bills', 'expiring-services'].includes(id) && (
        <Field label="未来天数">
          <Input
            type="number"
            min={1}
            max={90}
            value={windowDays(settings)}
            onChange={(event) =>
              update('days', Math.min(90, Math.max(1, Number(event.target.value))))
            }
          />
        </Field>
      )}
      {widget.pluginId === 'official.subscriptions' && id !== 'subscription-count' && (
        <Field label="统计币种" hint="多币种按币种分别展示，不使用隐含汇率。">
          <Select
            className="input"
            value={String(settings.currency || '')}
            onChange={(event) => update('currency', event.target.value)}
          >
            <option value="">{id === 'category-expenses' ? '首个有效订阅币种' : '所有币种'}</option>
            {currencies.map((currency) => (
              <option key={currency}>{currency}</option>
            ))}
          </Select>
        </Field>
      )}
    </div>
  );
}
