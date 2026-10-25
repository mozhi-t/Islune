import { useLayoutEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { WindowTitleBar } from '@islune/ui';
import { useAppStore } from '../stores/app';
import { useWindowMaterial } from './window-material';

export function WindowChrome() {
  useWindowMaterial();
  const [maximized, setMaximized] = useState(false);
  const [focused, setFocused] = useState(true);
  const native = isTauri() ? getCurrentWindow() : null;
  const notify = useAppStore((state) => state.notify);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!native) return;
    let live = true;
    let revision = 0;
    const sync = async () => {
      const current = ++revision;
      const value = await native.isMaximized();
      if (live && current === revision) {
        setMaximized(value);
        root.dataset.windowMaximized = String(value);
      }
    };
    void sync().catch(console.error);
    void native.isFocused().then((value) => {
      if (live) setFocused(value);
    });
    const resized = native.onResized(() => {
      void sync().catch(console.error);
    });
    const focus = native.onFocusChanged(({ payload }) => {
      if (live) setFocused(payload);
    });
    return () => {
      live = false;
      delete root.dataset.windowMaximized;
      for (const listener of [resized, focus]) void listener.then((unlisten) => unlisten());
    };
  }, []);

  function control(action: 'minimize' | 'toggleMaximize' | 'close') {
    if (native) void native[action]().catch((error) => notify(String(error), 'error'));
  }

  return (
    <WindowTitleBar
      title="Islune - 星序"
      focused={focused}
      maximized={maximized}
      draggable={!!native}
      onMinimize={native ? () => control('minimize') : undefined}
      onToggleMaximize={native ? () => control('toggleMaximize') : undefined}
      onClose={native ? () => control('close') : undefined}
    />
  );
}
