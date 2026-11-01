import { Checkbox, Select, Textarea } from '@islune/ui';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  addDays,
  addMonths,
  addWeeks,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfDay,
  startOfMonth,
  startOfWeek,
} from 'date-fns';
import { zhCN } from 'date-fns/locale';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  ListTodo,
  Plus,
  Repeat2,
  Trash2,
} from 'lucide-react';
import {
  Badge,
  Button,
  confirmDialog,
  Dialog,
  DialogFooter,
  Empty,
  Field,
  Input,
} from '@islune/ui';
import { useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { PageHeader } from '../../components/PageHeader';
import { Loading, QueryError } from '../../components/QueryState';
import { useRecords } from '../../hooks/useRecords';
import { call, db, number, text, type Row } from '../../services/core';
import { useAppStore } from '../../stores/app';
import {
  asLocalInput,
  calendarPlugin as plugin,
  fromLocalInput,
  inDay,
  localZone,
  occurrences,
  recurrence,
  recurrenceRule,
  validateRule,
  type Occurrence,
} from './model';
import './calendar.css';

type View = 'month' | 'week' | 'day';
interface Draft {
  id?: string;
  kind: 'event' | 'task';
  title: string;
  description: string;
  start: string;
  end: string;
  due: string;
  zone: string;
  allDay: boolean;
  location: string;
  color: string;
  rule: string;
  reminder: number;
  priority: number;
  category: string;
}
function fresh(kind: Draft['kind'], day = new Date()): Draft {
  const start = new Date(day);
  start.setHours(9, 0, 0, 0);
  const end = new Date(start);
  end.setHours(10);
  return {
    kind,
    title: '',
    description: '',
    start: asLocalInput(start.toISOString()),
    end: asLocalInput(end.toISOString()),
    due: '',
    zone: localZone,
    allDay: false,
    location: '',
    color: '#6688dd',
    rule: '',
    reminder: 15,
    priority: 0,
    category: '',
  };
}

export default function Calendar() {
  const events = useRecords(plugin, 'events');
  const tasks = useRecords(plugin, 'tasks');
  const subtasks = useRecords(plugin, 'subtasks');
  const categories = useRecords(plugin, 'categories');
  const client = useQueryClient();
  const notify = useAppStore((s) => s.notify);
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<View>('month');
  const [date, setDate] = useState(new Date());
  const [taskFilter, setTaskFilter] = useState('open');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [childTitle, setChildTitle] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const start =
    view === 'month'
      ? startOfWeek(startOfMonth(date), { weekStartsOn: 1 })
      : view === 'week'
        ? startOfWeek(date, { weekStartsOn: 1 })
        : startOfDay(date);
  const end =
    view === 'month'
      ? endOfWeek(endOfMonth(date), { weekStartsOn: 1 })
      : view === 'week'
        ? endOfWeek(date, { weekStartsOn: 1 })
        : date;
  const days = eachDayOfInterval({ start, end });
  const expanded = useMemo(() => occurrences(events.rows, start, end), [events.rows, +start, +end]);
  const visibleTasks = tasks.rows
    .filter(
      (row) =>
        taskFilter === 'all' ||
        (taskFilter === 'completed'
          ? !!number(row, 'completed')
          : !number(row, 'completed') &&
            (taskFilter === 'open' ||
              (text(row, 'due_at') &&
                (taskFilter === 'today'
                  ? isSameDay(new Date(text(row, 'due_at')), new Date())
                  : new Date(text(row, 'due_at')) < new Date())))),
    )
    .sort(
      (a, b) =>
        (number(a, 'priority') || 4) - (number(b, 'priority') || 4) ||
        text(a, 'due_at', '9999').localeCompare(text(b, 'due_at', '9999')),
    );
  function openRow(row: Row, kind: Draft['kind']) {
    const zone = text(row, 'timezone', localZone);
    setFailure('');
    setChildTitle('');
    setDraft({
      ...fresh(kind),
      id: row.id,
      title: text(row, 'title'),
      description: text(row, 'description'),
      start: asLocalInput(text(row, 'start_at'), zone),
      end: asLocalInput(text(row, 'end_at'), zone),
      due: asLocalInput(text(row, 'due_at')),
      zone,
      allDay: !!number(row, 'all_day'),
      location: text(row, 'location'),
      color: text(row, 'color', '#6688dd'),
      rule: recurrenceRule(row.recurrence),
      reminder: number(row, 'reminder_minutes', 15),
      priority: number(row, 'priority'),
      category: text(row, kind === 'event' ? 'category_id' : 'project_id'),
    });
  }
  useEffect(() => {
    const id = params.get('id');
    if (!id) return;
    const event = events.rows.find((row) => row.id === id);
    const task = tasks.rows.find((row) => row.id === id);
    if (event) {
      openRow(event, 'event');
      setDate(new Date(text(event, 'start_at')));
    } else if (task) openRow(task, 'task');
  }, [params, events.data, tasks.data]);
  useEffect(() => {
    const selectedDate = params.get('date');
    if (selectedDate && /^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
      const day = new Date(`${selectedDate}T12:00:00`);
      if (Number.isFinite(+day)) {
        setDate(day);
        setView('day');
      }
    }
  }, [params.get('date')]);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['records'] });
    void client.invalidateQueries({ queryKey: ['search'] });
  };
  function close() {
    setDraft(null);
    setFailure('');
    if (params.has('id')) {
      const next = new URLSearchParams(params);
      next.delete('id');
      setParams(next);
    }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    setBusy(true);
    setFailure('');
    try {
      if (!draft.title.trim()) throw new Error('请填写名称');
      validateRule(draft.rule);
      let startAt = '',
        endAt = '';
      if (draft.kind === 'event') {
        startAt = fromLocalInput(draft.start, draft.zone);
        endAt = fromLocalInput(draft.end, draft.zone);
        if (+new Date(endAt) <= +new Date(startAt)) throw new Error('结束时间必须晚于开始时间');
      }
      const dueAt = draft.due ? fromLocalInput(draft.due, localZone) : null;
      const values =
        draft.kind === 'event'
          ? {
              title: draft.title.trim(),
              description: draft.description,
              start_at: startAt,
              end_at: endAt,
              timezone: draft.zone,
              all_day: draft.allDay ? 1 : 0,
              location: draft.location,
              color: draft.color,
              recurrence: draft.rule ? { rrule: draft.rule } : {},
              reminder_minutes: draft.reminder,
              category_id: draft.category || null,
            }
          : {
              title: draft.title.trim(),
              description: draft.description,
              due_at: dueAt,
              priority: draft.priority,
              reminder_minutes: draft.reminder,
              project_id: draft.category || null,
              recurrence: draft.rule ? { rrule: draft.rule } : {},
            };
      const table = draft.kind === 'event' ? 'events' : 'tasks';
      const row = draft.id
        ? await db.update(plugin, table, draft.id, values)
        : await db.insert(plugin, table, values);
      const previous = await db.select(plugin, 'reminders', {
        where: { resource_type: table, resource_id: row.id },
      });
      for (const reminder of previous) await db.remove(plugin, 'reminders', reminder.id);
      const time = draft.kind === 'event' ? startAt : dueAt;
      if (time && draft.reminder >= 0)
        await db.insert(plugin, 'reminders', {
          resource_type: table,
          resource_id: row.id,
          remind_at: new Date(+new Date(time) - draft.reminder * 60000).toISOString(),
          minutes_before: draft.reminder,
          status: 'pending',
        });
      refresh();
      close();
      notify('已保存到本地');
    } catch (error) {
      refresh();
      setFailure((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function moveEvent(occurrence: Occurrence, target: Date, hour?: number) {
    const targetId = occurrence.row.id;
    const original = new Date(text(occurrence.row, 'start_at'));
    const finish = new Date(text(occurrence.row, 'end_at'));
    const next = new Date(target);
    next.setHours(hour ?? original.getHours(), original.getMinutes(), 0, 0);
    if (
      recurrenceRule(occurrence.row.recurrence) &&
      !(await confirmDialog({
        title: '调整整个重复日程系列？',
        description: '拖动会调整整个重复日程系列，是否继续？',
        confirmLabel: '调整整个系列',
      }))
    )
      return;
    try {
      await db.update(plugin, 'events', targetId, {
        start_at: next.toISOString(),
        end_at: new Date(+next + +finish - +original).toISOString(),
      });
      const reminders = await db.select(plugin, 'reminders', {
        where: { resource_type: 'events', resource_id: targetId },
      });
      for (const reminder of reminders)
        await db.update(plugin, 'reminders', reminder.id, {
          remind_at: new Date(+next - number(reminder, 'minutes_before', 15) * 60000).toISOString(),
          status: 'pending',
        });
      refresh();
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  }
  function dropped(e: React.DragEvent, day: Date, hour?: number) {
    e.preventDefault();
    const key = e.dataTransfer.getData('application/islune-event');
    const event = expanded.find((item) => item.key === key);
    if (event) void moveEvent(event, day, hour);
    else {
      const id = e.dataTransfer.getData('application/islune-task');
      const task = tasks.rows.find((row) => row.id === id);
      if (task) {
        const next = new Date(day);
        next.setHours(hour ?? 9, 0, 0, 0);
        void call('service_request', {
          pluginId: plugin,
          operation: 'calendar.schedule',
          payload: {
            taskId: id,
            startAt: next.toISOString(),
            endAt: new Date(+next + 3600000).toISOString(),
            timezone: localZone,
          },
        })
          .then(refresh)
          .catch((error) => notify(error.message, 'error'));
      }
    }
  }
  async function toggleTask(row: Row) {
    try {
      await call('service_request', {
        pluginId: plugin,
        operation: 'calendar.complete',
        payload: { id: row.id, completed: !number(row, 'completed') },
      });
      refresh();
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  }
  function eventButton(event: Occurrence, day?: Date) {
    return (
      <Button
        variant="ghost"
        key={event.key}
        className="calendar-event"
        style={{ borderLeftColor: text(event.row, 'color', '#6688dd') }}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('application/islune-event', event.key);
          e.stopPropagation();
        }}
        onClick={(e) => {
          e.stopPropagation();
          openRow(event.row, 'event');
        }}
      >
        <span>
          {number(event.row, 'all_day')
            ? '全天'
            : day && event.start < startOfDay(day)
              ? '进行中'
              : format(event.start, 'HH:mm')}
        </span>
        {text(event.row, 'title')}
        {recurrenceRule(event.row.recurrence) && <Repeat2 size={11} />}
      </Button>
    );
  }
  const shift = (direction: number) =>
    setDate(
      view === 'month'
        ? addMonths(date, direction)
        : view === 'week'
          ? addWeeks(date, direction)
          : addDays(date, direction),
    );
  return (
    <div className="page calendar-page">
      <PageHeader
        title="日程与任务"
        actions={
          <>
            <Button onClick={() => setDraft(fresh('task', date))}>
              <ListTodo size={16} /> 新建任务
            </Button>
            <Button variant="primary" onClick={() => setDraft(fresh('event', date))}>
              <Plus size={16} /> 新建日程
            </Button>
          </>
        }
      />
      <QueryError
        error={events.error || tasks.error}
        retry={() => {
          void events.refetch();
          void tasks.refetch();
        }}
      />
      <div className="calendar-workspace">
        <section className="calendar-pane ui-surface">
          <div className="calendar-toolbar">
            <div className="calendar-nav">
              <Button variant="ghost" aria-label="上一页" onClick={() => shift(-1)}>
                <ChevronLeft size={17} />
              </Button>
              <h2>
                {format(date, view === 'day' ? 'yyyy年M月d日 EEEE' : 'yyyy年M月', { locale: zhCN })}
              </h2>
              <Button variant="ghost" aria-label="下一页" onClick={() => shift(1)}>
                <ChevronRight size={17} />
              </Button>
              <Button onClick={() => setDate(new Date())}>今天</Button>
            </div>
            <div className="segmented">
              {(['month', 'week', 'day'] as View[]).map((mode) => (
                <Button
                  variant="ghost"
                  key={mode}
                  className={view === mode ? 'active' : ''}
                  onClick={() => setView(mode)}
                >
                  {{ month: '月', week: '周', day: '日' }[mode]}
                </Button>
              ))}
            </div>
          </div>
          {events.isLoading ? (
            <Loading />
          ) : view === 'month' ? (
            <>
              <div className="calendar-weekdays">
                {['一', '二', '三', '四', '五', '六', '日'].map((day) => (
                  <span key={day}>周{day}</span>
                ))}
              </div>
              <div className="calendar-month">
                {days.map((day) => (
                  <div
                    key={+day}
                    className={`calendar-cell ${isSameMonth(day, date) ? '' : 'outside'}`}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => dropped(e, day)}
                  >
                    <Button
                      variant="ghost"
                      className={`calendar-date ${isSameDay(day, new Date()) ? 'today' : ''}`}
                      onClick={() => setDraft(fresh('event', day))}
                    >
                      {format(day, 'd')}
                    </Button>
                    <div>
                      {expanded
                        .filter((event) => inDay(event, day))
                        .map((event) => eventButton(event, day))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div
              className="calendar-agenda"
              style={{ gridTemplateColumns: `repeat(${days.length}, minmax(100px,1fr))` }}
            >
              {days.map((day) => (
                <div className="calendar-day-column" key={+day}>
                  <Button
                    variant="ghost"
                    className="calendar-day-heading"
                    onClick={() => setDraft(fresh('event', day))}
                  >
                    {format(day, 'M/d EEEE', { locale: zhCN })}
                  </Button>
                  {expanded
                    .filter((event) => inDay(event, day) && number(event.row, 'all_day'))
                    .map((event) => eventButton(event, day))}
                  {Array.from({ length: 24 }, (_, hour) => (
                    <div
                      className="calendar-hour"
                      key={hour}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => dropped(e, day, hour)}
                    >
                      <Button
                        variant="ghost"
                        className="hour-label"
                        onClick={() => {
                          const next = new Date(day);
                          next.setHours(hour);
                          const item = fresh('event', next);
                          item.start = format(next, "yyyy-MM-dd'T'HH:mm");
                          item.end = format(new Date(+next + 3600000), "yyyy-MM-dd'T'HH:mm");
                          setDraft(item);
                        }}
                      >
                        {String(hour).padStart(2, '0')}:00
                      </Button>
                      {expanded
                        .filter(
                          (event) =>
                            inDay(event, day) &&
                            !number(event.row, 'all_day') &&
                            new Date(Math.max(+event.start, +startOfDay(day))).getHours() === hour,
                        )
                        .map((event) => eventButton(event, day))}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </section>
        <aside className="calendar-task-pane">
          <div className="section-title">
            <h2>
              <ListTodo size={18} /> 待办事项
            </h2>
            <Badge>{tasks.rows.filter((row) => !number(row, 'completed')).length}</Badge>
          </div>
          <Select
            className="input"
            aria-label="任务筛选"
            value={taskFilter}
            onChange={(e) => setTaskFilter(e.target.value)}
          >
            <option value="open">未完成</option>
            <option value="today">今天截止</option>
            <option value="overdue">已逾期</option>
            <option value="completed">已完成</option>
            <option value="all">全部任务</option>
          </Select>
          {tasks.isLoading ? (
            <Loading />
          ) : !visibleTasks.length ? (
            <Empty title="留一点空白" description="暂时没有符合条件的任务" />
          ) : (
            <div className="calendar-task-list">
              {visibleTasks.map((row) => (
                <div
                  key={row.id}
                  className={`calendar-task ${number(row, 'completed') ? 'completed' : ''}`}
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData('application/islune-task', row.id)}
                >
                  <Button
                    variant="ghost"
                    className="task-check"
                    aria-label={number(row, 'completed') ? '标记未完成' : '完成任务'}
                    onClick={() => void toggleTask(row).catch(() => {})}
                  >
                    {number(row, 'completed') ? <Check size={13} /> : null}
                  </Button>
                  <Button
                    variant="ghost"
                    className="task-details"
                    onClick={() => openRow(row, 'task')}
                  >
                    <strong>{text(row, 'title')}</strong>
                    <span>
                      {number(row, 'priority') > 0 && (
                        <b className={`priority priority-${number(row, 'priority')}`}>
                          P{number(row, 'priority')}
                        </b>
                      )}
                      {text(row, 'due_at') && (
                        <>
                          <Clock3 size={11} />
                          {format(new Date(text(row, 'due_at')), 'M/d HH:mm')}
                        </>
                      )}
                      {recurrenceRule(row.recurrence) && <Repeat2 size={12} />}
                    </span>
                  </Button>
                </div>
              ))}
            </div>
          )}
          <p className="muted calendar-tip">拖动任务到日历，可为它安排一个时间段。</p>
        </aside>
      </div>
      <Dialog
        open={!!draft}
        onOpenChange={(open) => {
          if (!open && !busy) close();
        }}
        title={
          draft ? `${draft.id ? '编辑' : '新建'}${draft.kind === 'event' ? '日程' : '任务'}` : ''
        }
      >
        {draft && (
          <form onSubmit={(e) => void save(e)} className="calendar-form">
            <Field label="名称">
              <Input
                autoFocus
                required
                maxLength={300}
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
            </Field>
            <Field label="描述">
              <Textarea
                className="input"
                rows={3}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </Field>
            {draft.kind === 'event' ? (
              <>
                <div className="form-row">
                  <Field label="开始">
                    <Input
                      required
                      type="datetime-local"
                      value={draft.start}
                      onChange={(e) => setDraft({ ...draft, start: e.target.value })}
                    />
                  </Field>
                  <Field label="结束">
                    <Input
                      required
                      type="datetime-local"
                      value={draft.end}
                      onChange={(e) => setDraft({ ...draft, end: e.target.value })}
                    />
                  </Field>
                </div>
                <div className="form-row">
                  <Field label="时区">
                    <Input
                      value={draft.zone}
                      onChange={(e) => setDraft({ ...draft, zone: e.target.value })}
                      list="calendar-zones"
                    />
                    <datalist id="calendar-zones">
                      {[
                        localZone,
                        'Asia/Shanghai',
                        'UTC',
                        'America/New_York',
                        'Europe/London',
                        'Asia/Tokyo',
                      ]
                        .filter((zone, index, all) => all.indexOf(zone) === index)
                        .map((zone) => (
                          <option key={zone}>{zone}</option>
                        ))}
                    </datalist>
                  </Field>
                  <Field label="颜色">
                    <Input
                      type="color"
                      value={draft.color}
                      onChange={(e) => setDraft({ ...draft, color: e.target.value })}
                    />
                  </Field>
                </div>
                <label className="check-label">
                  <Checkbox
                    checked={draft.allDay}
                    onChange={(e) => setDraft({ ...draft, allDay: e.target.checked })}
                  />{' '}
                  全天日程
                </label>
                <Field label="地点">
                  <Input
                    value={draft.location}
                    onChange={(e) => setDraft({ ...draft, location: e.target.value })}
                    placeholder="添加地点或会议链接"
                  />
                </Field>
              </>
            ) : (
              <div className="form-row">
                <Field label="截止时间">
                  <Input
                    type="datetime-local"
                    value={draft.due}
                    onChange={(e) => setDraft({ ...draft, due: e.target.value })}
                  />
                </Field>
                <Field label="优先级">
                  <Select
                    className="input"
                    value={draft.priority}
                    onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) })}
                  >
                    <option value={0}>普通</option>
                    <option value={1}>P1 · 高</option>
                    <option value={2}>P2 · 中</option>
                    <option value={3}>P3 · 低</option>
                  </Select>
                </Field>
              </div>
            )}
            <div className="form-row">
              <Field label="重复规则" hint="遵循 RFC 5545；修改将应用于整个系列">
                <Select
                  className="input"
                  value={
                    ['', 'FREQ=DAILY', 'FREQ=WEEKLY', 'FREQ=MONTHLY', 'FREQ=YEARLY'].includes(
                      draft.rule,
                    )
                      ? draft.rule
                      : 'custom'
                  }
                  onChange={(e) => {
                    if (e.target.value !== 'custom') setDraft({ ...draft, rule: e.target.value });
                  }}
                >
                  <option value="">不重复</option>
                  <option value="FREQ=DAILY">每天</option>
                  <option value="FREQ=WEEKLY">每周</option>
                  <option value="FREQ=MONTHLY">每月</option>
                  <option value="FREQ=YEARLY">每年</option>
                  <option value="custom">自定义 RRULE</option>
                </Select>
                <Input
                  aria-label="自定义重复规则"
                  value={draft.rule}
                  onChange={(e) => setDraft({ ...draft, rule: e.target.value })}
                  placeholder="FREQ=WEEKLY;BYDAY=MO,WE,FR"
                />
              </Field>
              <Field label="提醒">
                <Select
                  className="input"
                  value={draft.reminder}
                  onChange={(e) => setDraft({ ...draft, reminder: Number(e.target.value) })}
                >
                  {[
                    [-1, '不提醒'],
                    [0, '准时'],
                    [5, '提前 5 分钟'],
                    [15, '提前 15 分钟'],
                    [30, '提前 30 分钟'],
                    [60, '提前 1 小时'],
                    [1440, '提前 1 天'],
                  ].map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <Field label={draft.kind === 'event' ? '分类' : '项目分类'}>
              <Select
                className="input"
                value={draft.category}
                onChange={(e) => setDraft({ ...draft, category: e.target.value })}
              >
                <option value="">无分类</option>
                {categories.rows.map((row) => (
                  <option key={row.id} value={row.id}>
                    {text(row, 'name')}
                  </option>
                ))}
              </Select>
              <div className="inline-form">
                <Input
                  placeholder="新分类名称"
                  value={categoryName}
                  onChange={(e) => setCategoryName(e.target.value)}
                />
                <Button
                  type="button"
                  disabled={!categoryName.trim()}
                  onClick={() =>
                    void categories.insert
                      .mutateAsync({ name: categoryName.trim(), color: draft.color })
                      .then((row) => {
                        setDraft({ ...draft, category: row.id });
                        setCategoryName('');
                      })
                  }
                >
                  添加
                </Button>
              </div>
            </Field>
            {draft.kind === 'task' && draft.id && (
              <section className="subtask-section">
                <h3>子任务</h3>
                {subtasks.rows
                  .filter((row) => text(row, 'task_id') === draft.id)
                  .map((row) => (
                    <div className="subtask-row" key={row.id}>
                      <Checkbox
                        aria-label={`完成 ${text(row, 'title')}`}
                        checked={!!number(row, 'completed')}
                        onChange={(e) =>
                          subtasks.update.mutate({
                            id: row.id,
                            values: { completed: e.target.checked ? 1 : 0 },
                          })
                        }
                      />
                      <span>{text(row, 'title')}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label="删除子任务"
                        onClick={() => subtasks.remove.mutate(row.id)}
                      >
                        <Trash2 size={13} />
                      </Button>
                    </div>
                  ))}
                <div className="inline-form">
                  <Input
                    value={childTitle}
                    onChange={(e) => setChildTitle(e.target.value)}
                    placeholder="添加子任务"
                  />
                  <Button
                    type="button"
                    disabled={!childTitle.trim()}
                    onClick={() =>
                      void subtasks.insert
                        .mutateAsync({ task_id: draft.id, title: childTitle.trim() })
                        .then(() => setChildTitle(''))
                    }
                  >
                    添加
                  </Button>
                </div>
              </section>
            )}
            {failure && (
              <p role="alert" className="error-text">
                {failure}
              </p>
            )}
            <DialogFooter>
              {draft.id && (
                <Button
                  type="button"
                  variant="danger"
                  disabled={busy}
                  onClick={async () => {
                    const targetId = draft.id!;
                    const targetKind = draft.kind;
                    const remove = targetKind === 'event' ? events.remove : tasks.remove;
                    if (
                      !(await confirmDialog({
                        title: '删除此条目？',
                        description: '重复日程将删除整个系列。',
                        confirmLabel: '删除',
                        variant: 'danger',
                      }))
                    )
                      return;
                    setBusy(true);
                    try {
                      await remove.mutateAsync(targetId);
                      setDraft((current) =>
                        current?.id === targetId && current.kind === targetKind ? null : current,
                      );
                      setParams((current) => {
                        if (current.get('id') !== targetId) return current;
                        const next = new URLSearchParams(current);
                        next.delete('id');
                        return next;
                      });
                    } catch {
                      /* useRecords reports mutation errors. */
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Trash2 size={15} /> 删除
                </Button>
              )}
              <Button type="button" onClick={close} disabled={busy}>
                取消
              </Button>
              <Button type="submit" variant="primary" busy={busy}>
                保存
              </Button>
            </DialogFooter>
          </form>
        )}
      </Dialog>
    </div>
  );
}
