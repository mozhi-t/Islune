import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { Effect, getCurrentWindow } from '@tauri-apps/api/window';
import { settings } from '../services/core';
import { useAppStore } from '../stores/app';

interface MaterialPreferences {
  windowsBackdrop?: boolean;
  windowsBackdropTint?: number;
  reduceTransparency?: boolean;
  highContrast?: boolean;
}

export function windowsTint(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(100, value))
    : 56;
}

export function previewWindowsTint(value: number) {
  document
    .querySelector<HTMLElement>('.app')
    ?.style.setProperty('--windows-mica-tint', String(windowsTint(value) / 100));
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
let completedPreference: boolean | null = null;
const completionListeners = new Set<() => void>();
function completeMaterial(value: boolean | null) {
  if (completedPreference === value) return;
  completedPreference = value;
  completionListeners.forEach((listener) => listener());
}
const subscribeCompletion = (listener: () => void) => {
  completionListeners.add(listener);
  return () => completionListeners.delete(listener);
};
const readCompletion = () => completedPreference;

/** Reveal dependent controls after Windows has finished rebuilding its backdrop. */
export function useWindowMaterialReady(preferenceEnabled: boolean) {
  return useSyncExternalStore(subscribeCompletion, readCompletion) === preferenceEnabled;
}

/** Only the desktop host owns native materials; shared UI never invokes these APIs. */
export function useWindowMaterial() {
  const support = useWindowsMaterialSupport();
  const preferences = useQuery({
    queryKey: ['preferences'],
    queryFn: () => settings.get<MaterialPreferences>('ui.preferences'),
  });
  const notify = useAppStore((state) => state.notify);
  useEffect(() => {
    previewWindowsTint(windowsTint(preferences.data?.windowsBackdropTint));
  }, [preferences.data?.windowsBackdropTint]);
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
  const preferenceEnabled = preferences.data?.windowsBackdrop !== false;
  const enabled =
    support.supported &&
    preferenceEnabled &&
    !preferences.data?.reduceTransparency &&
    !preferences.data?.highContrast &&
    !systemSolid;
  const pending = support.pending || preferences.isPending;
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.windowMaterial = 'solid';
    completeMaterial(null);
    if (!isTauri() || !/Windows/i.test(navigator.userAgent) || pending) {
      if (!pending) completeMaterial(preferenceEnabled);
      return;
    }
    let live = true;
    let frame = 0;
    const painted = () => {
      // Native backdrop replacement can stall several WebView frames. Wait for
      // three responsive frames; never hold the native transition queue on rAF.
      if (document.hidden) completeMaterial(preferenceEnabled);
      else {
        const start = performance.now();
        let previous = start;
        let responsive = 0;
        const sample = (now: number) => {
          if (!live) return;
          responsive = now - previous < 34 ? responsive + 1 : 0;
          previous = now;
          if (responsive >= 3 || now - start > 750) completeMaterial(preferenceEnabled);
          else frame = requestAnimationFrame(sample);
        };
        frame = requestAnimationFrame(sample);
      }
    };
    const native = getCurrentWindow();
    transition = transition
      .catch(() => {})
      .then(async () => {
        if (enabled) await native.setEffects({ effects: [Effect.TabbedLight] });
        else await native.clearEffects();
        if (live) {
          root.dataset.windowMaterial = enabled ? 'mica' : 'solid';
          painted();
        }
      })
      .catch(() => {
        if (live) {
          root.dataset.windowMaterial = 'solid';
          painted();
          notify('当前设备无法启用 Windows 云母材质，已使用纯色背景', 'error');
        }
      });
    return () => {
      live = false;
      cancelAnimationFrame(frame);
    };
  }, [enabled, pending, preferenceEnabled, notify]);
}
