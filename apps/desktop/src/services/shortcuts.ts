export const defaultShortcuts: Record<string, string> = {
  search: 'CommandOrControl+K',
  new: 'CommandOrControl+N',
  capture: 'CommandOrControl+Shift+Space',
  settings: 'CommandOrControl+Comma',
  close: 'CommandOrControl+W',
  restore: 'CommandOrControl+Shift+T',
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
