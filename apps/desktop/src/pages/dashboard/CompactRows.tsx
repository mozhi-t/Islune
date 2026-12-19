import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Checkbox } from '@islune/ui';
import { Circle, CircleCheck, CircleDashed } from 'lucide-react';
import { call, db, text, type Row } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { canonicalId } from './legacy-widgets';
import { widgetIcon } from './widget-icon';
import type { Widget } from './layout';

// Only the legacy, packaged official lists use host services. Other views stay in the plugin frame.
export function legacyList(item: Widget) {
  const id = canonicalId(item.widgetId);
  switch (item.pluginId) {
    case 'official.task-list':
      if (
        [
          'today-tasks',
          'seven-day-tasks',
          'upcoming-tasks',
          'today-progress',
          'task-progress',
        ].includes(id)
      )
        return 'tasks';
      break;
    case 'official.notes':
      if (['recent-notes', 'favorite-notes'].includes(id)) return 'documents';
      break;
    case 'official.whiteboard':
      if (['recent-boards', 'favorite-boards'].includes(id)) return 'boards';
      break;
    case 'official.fragments':
      if (id === 'recent-fragments') return 'items';
  }
}

interface Line {
  title: string;
  meta?: string;
  priority?: number;
  source?: Row;
}
export function CompactRows({
  pluginId,
  lines,
  total = lines.length,
  complete,
  busy,
}: {
  pluginId: string;
  lines: Line[];
  total?: number;
  complete?: (r: Row) => void;
  busy?: boolean;
}) {
  const task = pluginId === 'official.task-list';
  const Icon = widgetIcon(pluginId);
  const path = '/' + pluginId.split('.').at(-1);
  const count = (
    <>
      <b>{total}</b>项待办
    </>
  );
  return (
    <div className="compact-rows" data-tasks={task}>
      {task &&
        (complete ? (
          <Link to={path} className="compact-total">
            {count}
          </Link>
        ) : (
          <span className="compact-total">{count}</span>
        ))}
      <div className="compact-lines">
        {lines.map(({ title, meta, priority = 0, source }, i) => {
          const content = (
            <>
              {task ? (
                <i
                  className="priority-mark"
                  data-priority={priority}
                  aria-label={['无优先级', '高优先级', '中优先级', '低优先级'][priority]}
                />
              ) : (
                <Icon size={14} />
              )}
              <span>{title}</span>
              {meta && <small>{meta}</small>}
            </>
          );
          return (
            <div key={source?.id ?? i} className="compact-entry">
              {task &&
                (source && complete ? (
                  <Checkbox
                    aria-label={'完成 ' + title}
                    checked={false}
                    disabled={busy}
                    onChange={() => complete(source)}
                  />
                ) : (
                  <Circle size={12} />
                ))}
              {source ? (
                <Link
                  className="compact-line"
                  title={title}
                  to={path + '?id=' + encodeURIComponent(source.id)}
                >
                  {content}
                </Link>
              ) : (
                <span className="compact-line">{content}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function capacity(item: Widget, fallback: number) {
  return Math.min(
    Math.max(1, Math.floor(Number(item.settings.limit) || fallback)),
    12,
    Math.max(1, item.h * 2 - 1),
  );
}
export function LegacyDocuments({ item, table }: { item: Widget; table: string }) {
  const { pluginId } = item;
  const options = {
    orderBy: 'updated_at',
    descending: true,
    limit: capacity(item, 4),
    ...(canonicalId(item.widgetId).startsWith('favorite-') ? { where: { favorite: 1 } } : {}),
  };
  const { data, error } = useQuery({
    queryKey: ['records', pluginId, table, options],
    networkMode: 'always',
    queryFn: () => db.select(pluginId, table, options),
  });
  if (!data?.length)
    return (
      <Link
        className="widget-empty"
        aria-busy={!data && !error}
        to={'/' + pluginId.split('.').at(-1)}
      >
        {error ? '读取失败' : data ? '暂无记录' : '正在读取…'}
      </Link>
    );
  return (
    <CompactRows
      pluginId={pluginId}
      lines={data.map((row) => ({
        source: row,
        title:
          text(row, 'title') || text(row, 'name') || text(row, 'content').slice(0, 100) || '未命名',
        meta:
          table === 'boards' && Array.isArray(row.elements)
            ? row.elements.filter((e) => !e?.isDeleted).length + ' 个元素'
            : text(row, 'updated_at').slice(5, 10).replace('-', '/'),
      }))}
    />
  );
}

function day(date = new Date(), timeZone = 'Asia/Shanghai') {
  try {
    return date.toLocaleDateString('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return '';
  }
}
function request<T>(operation: string, payload: Record<string, unknown> = {}) {
  return call<T>('service_request', {
    pluginId: 'official.task-list',
    operation: 'taskList.' + operation,
    payload,
  });
}
export function TaskCompletion({ percent, counts }: { percent: number; counts: string[] }) {
  return (
    <span className="task-completion">
      <span
        className="completion-dial"
        role="progressbar"
        aria-label="任务完成进度"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <svg viewBox="0 0 48 48" aria-hidden fill="none" stroke="currentColor" strokeWidth="4">
          <circle cx="24" cy="24" r="21" />
          <circle
            cx="24"
            cy="24"
            r="21"
            pathLength="100"
            strokeDasharray="100"
            strokeDashoffset={100 - percent}
            strokeLinecap={percent ? 'round' : 'butt'}
          />
        </svg>
        <strong>
          {percent}
          <small>%</small>
        </strong>
      </span>
      <span className="task-totals" data-long={counts.some((label) => /\d{3,}$/.test(label))}>
        {counts.map((label, i) => {
          const [name, n] = label.split(/\s+(?=\d+$)/);
          return (
            <span key={i}>
              {i ? <CircleDashed aria-hidden /> : <CircleCheck aria-hidden />}
              {name} <b>{n}</b>
            </span>
          );
        })}
      </span>
    </span>
  );
}
function dueDate(row: Row) {
  return (
    text(row, 'due_date') ||
    day(new Date(text(row, 'due_at')), text(row, 'timezone', 'Asia/Shanghai'))
  );
}
export function LegacyTasks({ item }: { item: Widget }) {
  const [today, setToday] = useState(() => day());
  useEffect(() => {
    const timer = window.setInterval(() => setToday(day()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const notify = useAppStore((s) => s.notify);
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ['records', 'official.task-list'] });
  const { data, error } = useQuery({
    queryKey: ['records', 'official.task-list', 'feed'],
    networkMode: 'always',
    queryFn: () => request<{ tasks: Row[] }>('list'),
  });
  const fail = (error: Error) => {
    notify(error.message, 'error');
    void refresh();
  };
  const complete = useMutation({
    mutationFn: (row: Row) =>
      request<Row>('complete', { id: row.id, expectedVersion: row.version, completed: true }),
    onError: fail,
    onSuccess: (result, row) => {
      let pending = false;
      notify('任务已完成', 'success', {
        duration: 8000,
        action: {
          label: '撤回',
          onPress: () => {
            if (pending) return;
            pending = true;
            void request('undo', {
              id: row.id,
              kind: 'complete',
              expectedVersion: result.version,
              previous: { completed: row.completed ?? 0, completed_at: row.completed_at ?? null },
            })
              .then(refresh)
              .catch(fail);
          },
        },
      });
      return refresh();
    },
  });
  const id = canonicalId(item.widgetId);
  if (data && (id === 'task-progress' || id === 'today-progress')) {
    const scope = data.tasks.filter(
      (row) => !row.deleted_at && (id === 'task-progress' || dueDate(row) === today),
    );
    const completed = scope.filter((row) => Number(row.completed)).length;
    return (
      <Link className="task-progress-link" to="/task-list">
        <TaskCompletion
          percent={scope.length ? Math.round((100 * completed) / scope.length) : 0}
          counts={['已完成 ' + completed, '未完成 ' + (scope.length - completed)]}
        />
      </Link>
    );
  }
  const days =
    id === 'today-tasks'
      ? 0
      : id === 'seven-day-tasks'
        ? 6
        : Math.min(90, Math.max(1, Number(item.settings.days) || 14));
  const end = new Date(today + 'T12:00:00Z');
  end.setUTCDate(end.getUTCDate() + days);
  const until = end.toISOString().slice(0, 10);
  const tasks = (data?.tasks ?? [])
    .filter((row) => !row.deleted_at && !Number(row.completed))
    .map((row) => ({
      source: row,
      title: text(row, 'title'),
      priority: Number(row.priority) || 0,
      time: text(row, 'due_time'),
      date: dueDate(row),
    }))
    .filter((t) => t.date >= today && t.date <= until)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (a.priority || 4) - (b.priority || 4) ||
        a.time.localeCompare(b.time),
    );
  if (!tasks.length)
    return (
      <Link className="widget-empty" aria-busy={!data && !error} to="/task-list">
        {error
          ? '读取任务失败'
          : !data
            ? '正在读取任务…'
            : days
              ? '暂时没有即将到期的任务'
              : '今天没有到期的待办'}
      </Link>
    );
  return (
    <CompactRows
      pluginId={item.pluginId}
      total={tasks.length}
      busy={complete.isPending}
      complete={complete.mutate}
      lines={tasks.slice(0, capacity(item, 6)).map((t) => ({
        ...t,
        meta: days ? t.date.slice(5).replace('-', '/') : t.time.slice(0, 5) || '全天',
      }))}
    />
  );
}
