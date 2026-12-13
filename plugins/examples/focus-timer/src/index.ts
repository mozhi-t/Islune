import {
  createPluginContext,
  input,
  output,
  type Json,
  type SearchProviderHit,
  type SearchProviderRequest,
  type UiNode,
} from '@workspace/plugin-sdk';

const context = createPluginContext();
type Timer = {
  running: boolean;
  startedAt: string | null;
  endsAt: number | null;
  remaining: number;
  duration: number;
  sessionId: string | null;
  recorded: boolean;
};
const defaultMinutes = () => {
  const value = context.settings.get<number>('durationMinutes');
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 240
    ? value
    : 25;
};
const initial = (): Timer => {
  const seconds = Math.round(defaultMinutes() * 60);
  return {
    running: false,
    startedAt: null,
    endsAt: null,
    remaining: seconds,
    duration: seconds,
    sessionId: null,
    recorded: false,
  };
};
const timer = (): Timer => (context.storage.get('timer') as unknown as Timer | null) ?? initial();
const persist = (state: Timer) => context.storage.set('timer', state as unknown as Json);
const remainingSeconds = (state: Timer) =>
  state.running && state.endsAt
    ? Math.max(0, Math.ceil((state.endsAt - Date.now()) / 1000))
    : state.remaining;
function tryCancel() {
  try {
    context.scheduler.cancel('focus-complete');
  } catch {
    /* Timer state remains available when scheduling permission is revoked. */
  }
}
function view(state: Timer): UiNode {
  const left = remainingSeconds(state);
  return {
    type: 'Card',
    props: {
      title: '专注时刻',
      description: state.running ? '给眼前的事情一点完整的时间' : '选择一件小事，开始一段专注',
    },
    children: [
      {
        type: 'Text',
        props: {
          text: `${Math.floor(left / 60)
            .toString()
            .padStart(2, '0')}:${(left % 60).toString().padStart(2, '0')}`,
          variant: 'display',
        },
      },
      {
        type: 'Progress',
        props: { value: state.duration - left, max: state.duration, label: '专注进度' },
      },
      {
        type: 'Layout',
        props: { direction: 'row', gap: 8 },
        children: [
          {
            type: 'Button',
            props: { text: state.running ? '暂停' : '开始', variant: 'primary' },
            action: { entrypoint: state.running ? 'pause' : 'start' },
          },
          {
            type: 'Button',
            props: { text: '重置', variant: 'secondary' },
            action: { entrypoint: 'reset' },
          },
          ...(left === 0 && state.startedAt && !state.recorded
            ? [
                {
                  type: 'Button' as const,
                  props: { text: '完成并记录' },
                  action: { entrypoint: 'complete' },
                },
              ]
            : []),
        ],
      },
    ],
  };
}

export function activate() {
  context.widgets.register('focus-timer');
  context.commands.register('focus-start');
  output({ ready: true });
}
export function render() {
  output(view(timer()));
}
export function start() {
  const request = input<{ minutes?: number } | null>();
  const state = timer();
  if (state.running) {
    output({ running: true });
    return;
  }
  if (state.recorded || remainingSeconds(state) <= 0) Object.assign(state, initial());
  if (request?.minutes !== undefined) {
    if (!Number.isFinite(request.minutes) || request.minutes < 1 || request.minutes > 240)
      throw new Error('专注时间必须为 1–240 分钟');
    state.remaining = Math.round(request.minutes * 60);
    state.duration = state.remaining;
  }
  const now = Date.now();
  if (!state.startedAt) {
    state.startedAt = new Date(now).toISOString();
    state.sessionId = `focus-${now}-${Math.random().toString(36).slice(2, 10)}`;
  }
  state.endsAt = now + state.remaining * 1000;
  state.running = true;
  persist(state);
  let warning: string | null = null;
  try {
    context.scheduler.schedule(
      'focus-complete',
      new Date(state.endsAt).toISOString(),
      'handle_event',
      { event: 'timer.complete' },
    );
  } catch {
    warning = '计时已开始；提醒未启用，到时可手动完成。';
  }
  output({ running: true, endsAt: state.endsAt, warning });
}
export function pause() {
  const state = timer();
  state.remaining = remainingSeconds(state);
  state.running = false;
  state.endsAt = null;
  persist(state);
  tryCancel();
  output({ paused: true });
}
export function reset() {
  tryCancel();
  persist(initial());
  output({ reset: true });
}
export function complete() {
  const state = timer();
  if (!state.startedAt || state.recorded || remainingSeconds(state) > 0) {
    output({ completed: false });
    return;
  }
  // Stable ID makes a retried completion safe if the process stopped after INSERT.
  const existing = context.database.select({
    table: 'sessions',
    where: { id: state.sessionId },
    limit: 1,
  });
  if (!existing.length)
    context.database.insert('sessions', {
      id: state.sessionId,
      started_at: state.startedAt,
      completed_at: new Date().toISOString(),
      duration_seconds: state.duration,
    });
  state.running = false;
  state.remaining = 0;
  state.endsAt = null;
  state.recorded = true;
  persist(state);
  try {
    context.notifications.send('专注完成', '这一段时间属于你。起身休息一下吧。', {
      temporary: false,
    });
  } catch {
    /* Permission revocation must not lose the completed session. */
  }
  output({ completed: true });
}
export function handle_event() {
  complete();
}

type Session = { id: string; started_at: string; completed_at: string; duration_seconds: number };
const sessionTitle = (session: Session) =>
  `${session.started_at.slice(0, 10)} · 专注 ${Math.round(session.duration_seconds / 60)} 分钟`;
export function search_sessions() {
  const request = input<SearchProviderRequest>();
  const query = request.query.trim().toLocaleLowerCase();
  const limit = Math.max(1, Math.min(10, Math.floor(request.limit || 10)));
  const sessions = context.database.select({
    table: 'sessions',
    orderBy: 'completed_at',
    descending: true,
    limit: 100,
  }) as unknown as Session[];
  const hits: SearchProviderHit[] = sessions
    .filter((session) => sessionTitle(session).toLocaleLowerCase().includes(query))
    .slice(0, limit)
    .map((session) => ({
      id: session.id,
      title: sessionTitle(session),
      excerpt: `完成于 ${session.completed_at}`,
      pageId: 'focus-history',
      payload: { resourceId: session.id },
    }));
  output(hits as unknown as Json);
}
export function render_history() {
  const request = input<{ resourceId?: string } | null>();
  const sessions = context.database.select({
    table: 'sessions',
    ...(request?.resourceId ? { where: { id: request.resourceId } } : {}),
    orderBy: 'completed_at',
    descending: true,
    limit: 20,
  }) as unknown as Session[];
  output({
    type: 'Card',
    props: {
      title: '专注记录',
      description: request?.resourceId ? '从搜索打开的专注时段' : '最近完成的 20 段专注时间',
    },
    children: [
      {
        type: 'List',
        props: { emptyText: '完成第一段专注后，记录会出现在这里。' },
        children: sessions.map((session): UiNode => ({
          type: 'Layout',
          id: session.id,
          props: { direction: 'column', gap: 4 },
          children: [
            { type: 'Text', props: { text: sessionTitle(session) } },
            {
              type: 'Text',
              props: { text: `完成于 ${session.completed_at}`, variant: 'caption', muted: true },
            },
          ],
        })),
      },
    ],
  });
}
export function render_settings() {
  const request = input<{ save?: boolean; values?: { minutes?: string | number } } | null>();
  if (request?.save) {
    const minutes = Number(request.values?.minutes);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 240 || !Number.isInteger(minutes))
      throw new Error('默认专注时长需要为 1–240 之间的整数分钟');
    context.settings.set('durationMinutes', minutes);
    if (!timer().running) persist(initial());
  }
  output({
    type: 'Card',
    props: { title: '专注偏好', description: '正在进行的专注会保留当前时长。' },
    children: [
      {
        type: 'Input',
        id: 'minutes',
        props: {
          label: '默认时长（分钟）',
          inputType: 'number',
          value: String(defaultMinutes()),
          min: 1,
          max: 240,
          step: 1,
        },
      },
      {
        type: 'Button',
        props: { text: '保存偏好', variant: 'primary' },
        action: { entrypoint: 'render_settings', payload: { save: true } },
      },
      ...(request?.save
        ? [
            {
              type: 'Text' as const,
              props: { text: '已保存，下次开始专注时生效。', variant: 'caption', muted: true },
            },
          ]
        : []),
    ],
  });
}
