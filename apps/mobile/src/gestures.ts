export const gestures = [
  ['left', '向左滑动'],
  ['right', '向右滑动'],
  ['up', '向上滑动'],
] as const;

export const gestureActions = {
  next: '下一页',
  previous: '上一页',
  search: '全局搜索',
  capture: '快速收集',
  notifications: '通知中心',
  home: '主页',
  apps: '应用',
  settings: '设置',
  none: '无操作',
} as const;

type Gesture = (typeof gestures)[number][0];
export type GestureAction = keyof typeof gestureActions;
export type GestureSettings = Record<Gesture, GestureAction> & { enabled: boolean };

export const defaultGestures: GestureSettings = {
  enabled: true,
  left: 'next',
  right: 'previous',
  up: 'search',
};

export function resolveGestures(stored: Partial<GestureSettings> | null): GestureSettings {
  const result = { ...defaultGestures, enabled: stored?.enabled !== false };
  for (const [id] of gestures) {
    const value = stored?.[id];
    if (typeof value === 'string' && Object.hasOwn(gestureActions, value)) result[id] = value;
  }
  return result;
}

// Distances are in CSS pixels. Leave a dead zone between axes for diagonal drags.
export function dockGesture(dx: number, dy: number): Gesture | undefined {
  const x = Math.abs(dx);
  const y = Math.abs(dy);
  if (x >= 44 && x > y * 1.5) return dx < 0 ? 'left' : 'right';
  if (dy <= -44 && y > x * 1.5) return 'up';
}

type Section = 'home' | 'apps' | 'settings';

export function adjacentSection(
  section: Section,
  next: boolean,
  hideHome: boolean,
): Section | undefined {
  const tabs: Section[] = hideHome ? ['apps', 'settings'] : ['home', 'apps', 'settings'];
  return tabs[tabs.indexOf(section) + (next ? 1 : -1)];
}
