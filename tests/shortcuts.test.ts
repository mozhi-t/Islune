import { expect, it } from 'vitest';
import {
  matchesShortcut,
  shortcutForEvent,
  shortcutValue,
} from '../apps/desktop/src/services/shortcuts';
const event = {
  key: 'k',
  code: 'KeyK',
  ctrlKey: true,
  metaKey: false,
  shiftKey: false,
  altKey: false,
};
it('matches exact modifiers on Windows and macOS', () => {
  expect(matchesShortcut(event, 'CommandOrControl+K')).toBe(true);
  expect(matchesShortcut({ ...event, ctrlKey: false, metaKey: true }, 'CommandOrControl+K')).toBe(
    true,
  );
  expect(matchesShortcut({ ...event, shiftKey: true }, 'CommandOrControl+K')).toBe(false);
  expect(matchesShortcut({ ...event, ctrlKey: false }, 'CommandOrControl+K')).toBe(false);
});
it('normalizes space and comma without matching ordinary typing', () => {
  expect(
    matchesShortcut(
      { ...event, key: ' ', code: 'Space', shiftKey: true },
      'CommandOrControl+Shift+Space',
    ),
  ).toBe(true);
  expect(matchesShortcut({ ...event, key: ',', code: 'Comma' }, 'CommandOrControl+Comma')).toBe(
    true,
  );
});

it('records shifted keys in a form the application and global shortcut parser can use', () => {
  const equal = { ...event, key: '+', code: 'Equal', shiftKey: true };
  expect(shortcutForEvent(equal)).toBe('CommandOrControl+Shift+Equal');
  expect(matchesShortcut(equal, 'CommandOrControl+Shift+Equal')).toBe(true);

  const digit = { ...event, key: '*', code: 'Digit8', shiftKey: true };
  expect(shortcutForEvent(digit)).toBe('CommandOrControl+Shift+8');
  expect(matchesShortcut(digit, 'CommandOrControl+Shift+*')).toBe(true);
});

it('updates stored legacy defaults and respects existing or explicit custom bindings', () => {
  expect(shortcutValue('search', { search: 'CommandOrControl+K' })).toBe(
    'CommandOrControl+Shift+F',
  );
  expect(shortcutValue('search', { search: 'CommandOrControl+E' })).toBe('CommandOrControl+E');
  expect(shortcutValue('search', { desktop: { search: 'CommandOrControl+K' } })).toBe(
    'CommandOrControl+K',
  );
  expect(shortcutValue('search', { close: 'CommandOrControl+Shift+F' })).toBe('CommandOrControl+K');
});
