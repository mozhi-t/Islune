import {
  ChartColumn,
  CheckCheck,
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
  ...define('official.task-list', [
    ['seven-day-tasks', '近7天任务', '未来七天的任务清单', ListTodo, 6],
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
export const canonicalOfficialWidgetId = (id: string) => aliases[id] ?? id;
