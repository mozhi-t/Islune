import {
  Bell,
  Cloud,
  Database,
  Download,
  Info,
  Keyboard,
  Palette,
  PanelLeft,
  Puzzle,
  Settings2,
  ShieldCheck,
} from 'lucide-react';

export const settingsSections = [
  ['general', '通用', Settings2],
  ['appearance', '外观', Palette],
  ['home-navigation', '首页与导航', PanelLeft],
  ['shortcuts', '快捷键', Keyboard],
  ['notifications', '通知', Bell],
  ['data', '数据管理', Database],
  ['privacy', '隐私与数据安全', ShieldCheck],
  ['sync', '同步与备份', Cloud],
  ['plugins', '插件管理', Puzzle],
  ['update', '软件更新', Download],
  ['about', '关于', Info],
] as const;

export type SettingsSection = (typeof settingsSections)[number][0];

const sectionAliases = new Map<string, SettingsSection>([
  ['sidebar', 'home-navigation'],
  ['permissions', 'plugins'],
]);

export function resolveSettingsSection(section: string) {
  const active = sectionAliases.get(section) ?? section;
  return settingsSections.find(([id]) => id === active);
}
