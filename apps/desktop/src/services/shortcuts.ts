interface ShortcutDefinition {
  label: string;
  default: string;
  previousDefault?: string;
  global?: boolean;
}

const definitions = {
  search: {
    label: '搜索与命令',
    default: 'CommandOrControl+Shift+F',
    previousDefault: 'CommandOrControl+K',
  },
  home: {
    label: '返回主页',
    default: 'CommandOrControl+Alt+A',
    previousDefault: 'CommandOrControl+Alt+H',
  },
  settings: {
    label: '打开设置',
    default: 'CommandOrControl+Alt+S',
    previousDefault: 'CommandOrControl+Comma',
  },
  close: { label: '关闭当前页面', default: 'CommandOrControl+W' },
  restore: { label: '恢复关闭的页面', default: 'CommandOrControl+Shift+T' },
  notifications: {
    label: '打开通知中心',
    default: 'CommandOrControl+Alt+D',
    previousDefault: 'CommandOrControl+Alt+N',
  },
} satisfies Record<string, ShortcutDefinition>;

export type ShortcutId = keyof typeof definitions;
export const shortcutDefinitions: Record<ShortcutId, ShortcutDefinition> = definitions;
export const shortcutIds = Object.keys(shortcutDefinitions) as ShortcutId[];
export const shortcutsQueryKey = ['shortcuts'] as const;

export type StoredShortcuts = Partial<Record<ShortcutId | 'capture', string>> & {
  desktop?: Partial<Record<ShortcutId, string>>;
};

export const shortcutGroups: { title: string; ids: readonly ShortcutId[] }[] = [
  { title: '搜索', ids: ['search'] },
  { title: '页面导航', ids: ['home', 'settings', 'close', 'restore'] },
  { title: '通知', ids: ['notifications'] },
];

export function captureShortcutValue(saved?: StoredShortcuts | null) {
  const value = saved?.capture;
  return typeof value === 'string' && value ? value : 'CommandOrControl+Shift+Space';
}

function customShortcut(id: ShortcutId, saved?: StoredShortcuts | null) {
  const explicit = saved?.desktop?.[id];
  if (typeof explicit === 'string' && explicit) return explicit;
  // Older versions sometimes stored the default alongside unrelated changes.
  const previous = saved?.[id];
  if (
    typeof previous === 'string' &&
    previous &&
    previous.toLowerCase() !== shortcutDefinitions[id].previousDefault?.toLowerCase()
  )
    return previous;
}

export function shortcutValue(id: ShortcutId, saved?: StoredShortcuts | null) {
  const definition = shortcutDefinitions[id];
  const custom = customShortcut(id, saved);
  if (custom) return custom;
  if (
    definition.previousDefault &&
    [captureShortcutValue(saved), ...shortcutIds.map((other) => customShortcut(other, saved))].some(
      (binding) => binding?.toLowerCase() === definition.default.toLowerCase(),
    )
  )
    return definition.previousDefault;
  return definition.default;
}

type ShortcutEvent = Pick<
  KeyboardEvent,
  'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'key' | 'code'
>;

const punctuation: Record<string, string> = {
  Backquote: '`',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Equal: '=',
  Minus: '-',
  Period: '.',
  Quote: "'",
  Semicolon: ';',
  Slash: '/',
};

export function shortcutForEvent(event: ShortcutEvent) {
  if (
    !(event.ctrlKey || event.metaKey) ||
    ['Control', 'Meta', 'Shift', 'Alt', 'AltGraph', 'Dead', 'Process', 'Unidentified'].includes(
      event.key,
    )
  ) {
    return null;
  }
  const key =
    event.code === 'Space' ||
    Object.hasOwn(punctuation, event.code) ||
    event.code.startsWith('Numpad')
      ? event.code
      : /^Digit[0-9]$/.test(event.code)
        ? event.code.slice(-1)
        : event.key.length === 1
          ? event.key.toUpperCase()
          : event.key;
  return [
    'CommandOrControl',
    ...(event.shiftKey ? ['Shift'] : []),
    ...(event.altKey ? ['Alt'] : []),
    key,
  ].join('+');
}

export function matchesShortcut(event: ShortcutEvent, shortcut: string) {
  const recorded = shortcutForEvent(event);
  if (!recorded) return false;
  const tokens = shortcut.toLowerCase().split('+');
  const key = tokens.at(-1);
  if (
    !tokens.includes('commandorcontrol') ||
    tokens.includes('shift') !== event.shiftKey ||
    tokens.includes('alt') !== event.altKey
  ) {
    return false;
  }
  // Older settings used the character produced by shifted punctuation and number keys.
  return (
    recorded.toLowerCase().split('+').at(-1) === key ||
    (!event.code.startsWith('Numpad') && event.key.toLowerCase() === key)
  );
}

export function formatShortcut(shortcut: string) {
  return shortcut
    .split('+')
    .map((key) => (key === 'CommandOrControl' ? 'Ctrl / ⌘' : (punctuation[key] ?? key)))
    .join(' + ');
}
