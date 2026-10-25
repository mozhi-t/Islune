import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { Effect, getCurrentWindow } from '@tauri-apps/api/window';
import { settings } from '../services/core';
import { useAppStore } from '../stores/app';

interface MaterialPreferences {
  windowsBackdrop?: boolean;
  reduceTransparency?: boolean;
  highContrast?: boolean;
}

export function useWindowsMaterialSupport() {
  const desktop = isTauri() && /Windows/i.test(navigator.userAgent);
  const query = useQuery({
    queryKey: ['windows-material-support'],
    enabled: desktop,
    staleTime: Infinity,
    queryFn: async () => {
      const hints = (
        navigator as Navigator & {
          userAgentData?: {
            getHighEntropyValues: (hints: string[]) => Promise<{ platformVersion?: string }>;
          };
        }
      ).userAgentData;
      // Windows 11 deliberately keeps Windows NT 10.0 in the legacy UA string.
      // Edge's platformVersion client hint uses 13+ for Windows 11.
      const version = await hints?.getHighEntropyValues(['platformVersion']);
      return Number.parseInt(version?.platformVersion ?? '', 10) >= 13;
    },
  });
  return { supported: desktop && query.data === true, pending: desktop && query.isPending };
}

// Serialize native transitions, including rapid preference changes and StrictMode mounts.
let transition: Promise<void> = Promise.resolve();

/** Only the desktop host owns native materials; shared UI never invokes these APIs. */
export function useWindowMaterial() {
  const support = useWindowsMaterialSupport();
  const preferences = useQuery({
    queryKey: ['preferences'],
    queryFn: () => settings.get<MaterialPreferences>('ui.preferences'),
  });
  const notify = useAppStore((state) => state.notify);
  const [systemSolid, setSystemSolid] = useState(false);
  useEffect(() => {
    const media = matchMedia(
      '(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)',
    );
    const update = () => setSystemSolid(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const enabled =
    support.supported &&
    preferences.data?.windowsBackdrop !== false &&
    !preferences.data?.reduceTransparency &&
    !preferences.data?.highContrast &&
    !systemSolid;
  const pending = support.pending || preferences.isPending;
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.windowMaterial = 'solid';
    if (!isTauri() || !/Windows/i.test(navigator.userAgent) || pending) return;
    let live = true;
    const native = getCurrentWindow();
    transition = transition
      .catch(() => {})
      .then(async () => {
        if (enabled) await native.setEffects({ effects: [Effect.TabbedLight] });
        else await native.clearEffects();
        if (live) root.dataset.windowMaterial = enabled ? 'mica' : 'solid';
      })
      .catch(() => {
        if (live) {
          root.dataset.windowMaterial = 'solid';
          notify('当前设备无法启用 Windows 云母材质，已使用纯色背景', 'error');
        }
      });
    return () => {
      live = false;
    };
  }, [enabled, pending, notify]);
}
