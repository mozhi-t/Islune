export const settingsSections = [
  ['general', '通用'],
  ['appearance', '外观'],
  ['shortcuts', '快捷键'],
  ['notifications', '通知'],
  ['data', '数据管理'],
  ['sync', '备份与同步'],
  ['plugins', '插件管理'],
  ['about', '关于'],
] as const;

export type SettingsSection = (typeof settingsSections)[number][0];

const sectionAliases = new Map<string, SettingsSection>([
  ['sidebar', 'appearance'],
  ['privacy', 'data'],
  ['permissions', 'plugins'],
]);

export function resolveSettingsSection(section: string) {
  const active = sectionAliases.get(section) ?? section;
  return settingsSections.find(([id]) => id === active);
}
