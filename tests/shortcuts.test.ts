import { expect, it } from 'vitest';
import { matchesShortcut } from '../apps/desktop/src/services/shortcuts';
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
