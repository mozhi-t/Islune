import type { Definition } from './layout';
// Older official manifests have no sample data. Never open a plugin or read records in the picker.
const aliases: Record<string, string> = {
  'today-events': 'today-tasks',
  'week-calendar': 'seven-day-tasks',
  'notes.recent': 'recent-notes',
  'notes.favorites': 'favorite-notes',
  'notes.quick': 'quick-note',
  'notes.preview': 'note-preview',
  'calendar.today': 'today-tasks',
  'calendar.week': 'seven-day-tasks',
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
export function canonicalId(id: string) {
  return Object.hasOwn(aliases, id) ? aliases[id] : id;
}
const samples: Record<string, [number, number, NonNullable<Definition['preview']>]> = {
  'seven-day-tasks': [4, 3, { rows: ['准备周会', '整理书架', '取快递'] }],
  'today-tasks': [4, 2, { rows: ['整理会议记录', '阅读 20 分钟', '取快递'] }],
  'upcoming-tasks': [4, 3, { rows: ['提交方案', '预约取书'] }],
  'task-progress': [2, 2, { value: '75%', progress: 75, rows: ['已完成 18', '未完成 6'] }],
  'today-progress': [3, 2, { value: '40%', progress: 40, rows: ['已完成 2', '未完成 3'] }],
  'task-count': [2, 2, { value: '24' }],
  'today-pending': [2, 2, { value: '3' }],
  'recent-notes': [3, 2, { rows: ['旅行手记', '读书摘录', '工作周报'] }],
  'favorite-notes': [4, 3, { rows: ['书单', '会议模板'] }],
  'quick-note': [4, 3, { rows: ['春日出行', '周六沿湖骑行，记得带相机。'] }],
  'note-preview': [4, 4, { rows: ['旅行手记', '沿着海边的小路走到灯塔。'] }],
  'quick-fragment': [4, 3, { rows: ['傍晚的光适合拍一张街景。'] }],
  'recent-fragments': [3, 2, { rows: ['周末去看展', '下次试试慢速快门'] }],
  'note-count': [2, 2, { value: '128' }],
  'random-fragment': [4, 3, { rows: ['用一张照片记录春天。'] }],
  'monthly-cost': [4, 3, { value: '¥ 168.00' }],
  'upcoming-bills': [4, 3, { rows: ['音乐会员 · 明天', '云存储 · 周五'] }],
  'expiring-services': [4, 3, { rows: ['视频会员 · 还剩 5 天', '云盘 · 还剩 8 天'] }],
  'subscription-count': [2, 2, { value: '8' }],
  'category-expenses': [4, 4, { rows: ['影音 · ¥ 36', '工具 · ¥ 25', '阅读 · ¥ 18'] }],
  'recent-boards': [4, 3, { rows: ['首页草图', '项目计划'] }],
  'favorite-boards': [4, 3, { rows: ['灵感收集', '产品路线图'] }],
  'board-preview': [4, 3, { rows: ['交互流程图'] }],
};
export function legacyWidget(pluginId: string, id: string) {
  const key = canonicalId(id);
  if (!pluginId.startsWith('official.') || !Object.hasOwn(samples, key)) return;
  const [w, h, preview] = samples[key];
  return { w, h, preview };
}
