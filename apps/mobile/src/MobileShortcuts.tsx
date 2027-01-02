import { useEffect, useEffectEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ShortcutSettings } from '../../desktop/src/components/ShortcutSettings';
import {
  matchesShortcut,
  shortcutDefinitions,
  shortcutIds,
  type ShortcutId,
  type StoredShortcuts,
} from '../../desktop/src/services/shortcuts';
import { getSetting, setSetting } from './api';

const key = 'ui.mobileShortcuts';
// These are explicit local overrides. Desktop's legacy default migration does not apply.
function localShortcut(id: ShortcutId, saved?: StoredShortcuts | null) {
  const value = saved?.[id];
  return typeof value === 'string' && value ? value : shortcutDefinitions[id].default;
}

const bindings = {
  value: localShortcut,
  queryKey: [key],
  queryFn: () => getSetting<StoredShortcuts>(key),
  async save({ id, accelerator }: { id: ShortcutId; accelerator: string | null }) {
    const saved = { ...(await getSetting<StoredShortcuts>(key)) };
    if (accelerator) saved[id] = accelerator;
    else delete saved[id];
    await setSetting(key, saved);
    return saved;
  },
};

export function MobileShortcutSettings() {
  return (
    <>
      <p className="mobile-keyboard-note">
        连接外接键盘后，点按组合键即可修改。快捷键仅在 Islune 主界面内生效。
      </p>
      <ShortcutSettings local={bindings} />
    </>
  );
}

export function useMobileShortcuts(enabled: boolean, run: (id: ShortcutId) => void) {
  const shortcuts = useQuery({ queryKey: bindings.queryKey, queryFn: bindings.queryFn });
  const handle = useEffectEvent((event: KeyboardEvent) => {
    if (
      !enabled ||
      !shortcuts.isSuccess ||
      event.defaultPrevented ||
      event.isComposing ||
      event.repeat ||
      !(event.ctrlKey || event.metaKey) ||
      event.getModifierState('AltGraph')
    )
      return;
    if (
      document.querySelector(
        '.privacy-lock-screen,[role="dialog"],[role="listbox"],[role="menu"]',
      ) ||
      (event.target instanceof HTMLElement &&
        event.target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"]'))
    )
      return;
    const id = shortcutIds.find((id) => matchesShortcut(event, localShortcut(id, shortcuts.data)));
    if (!id) return;
    event.preventDefault();
    run(id);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handle(event);
    // The shared recorder consumes shortcut edits during capture, before this listener.
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
}
