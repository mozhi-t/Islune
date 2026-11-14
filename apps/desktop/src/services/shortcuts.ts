export const defaultShortcuts: Record<string, string> = {
  search: 'CommandOrControl+K',
  new: 'CommandOrControl+N',
  capture: 'CommandOrControl+Shift+Space',
  settings: 'CommandOrControl+Comma',
  close: 'CommandOrControl+W',
  restore: 'CommandOrControl+Shift+T',
};
export const shortcutLabels: Record<string, string> = {
  search: '搜索与命令',
  new: '快速新建',
  capture: '全局快捷收集',
  settings: '打开设置',
  close: '关闭当前页面',
  restore: '恢复关闭的页面',
};
export function matchesShortcut(
  event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'key' | 'code'>,
  shortcut: string,
) {
  const tokens = shortcut.toLowerCase().split('+');
  const key = tokens.at(-1);
  if (
    tokens.includes('commandorcontrol') !== !!(event.ctrlKey || event.metaKey) ||
    tokens.includes('shift') !== event.shiftKey ||
    tokens.includes('alt') !== event.altKey
  )
    return false;
  return key === 'space'
    ? event.code === 'Space'
    : key === 'comma'
      ? event.key === ','
      : event.key.toLowerCase() === key;
}
