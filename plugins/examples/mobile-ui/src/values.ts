export const defaults = { name: '我的组件', enabled: true, level: 50, accent: 'blue' };
export const accents = { blue: '星蓝', neutral: '中性灰', green: '青绿' };

export function normalize(value: Partial<typeof defaults>): typeof defaults {
  return {
    name: typeof value.name === 'string' ? value.name.trim().slice(0, 60) : defaults.name,
    enabled: typeof value.enabled === 'boolean' ? value.enabled : defaults.enabled,
    level:
      typeof value.level === 'number' && Number.isFinite(value.level)
        ? Math.round(Math.max(0, Math.min(100, value.level)))
        : defaults.level,
    accent: Object.hasOwn(accents, value.accent ?? '') ? value.accent! : defaults.accent,
  };
}
