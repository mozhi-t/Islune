import { useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  applyUiAppearance,
  useThemeScheme,
  type AppearancePreferences,
} from '@islune/ui/appearance';
import { settings } from '../services/core';
import { useAppStore } from '../stores/app';

export type StartupAnimation = 'vivid' | 'particles';

export interface DesktopPreferences extends AppearancePreferences {
  startupAnimation?: StartupAnimation;
  collapsed?: boolean;
  reduceMotion?: boolean;
  reduceTransparency?: boolean;
  highContrast?: boolean;
  windowsBackdrop?: boolean;
  windowsBackdropTint?: number;
  hiddenNavigation?: string[];
  navigationOrder?: string[];
  removeHome?: boolean;
  expandDashboard?: boolean;
}

export function startupAnimation(preferences?: DesktopPreferences | null): StartupAnimation {
  return preferences?.startupAnimation === 'particles' ? 'particles' : 'vivid';
}

export function useDesktopPreferences(enabled = true, mobile = false) {
  return useQuery({
    queryKey: [mobile ? 'ui.mobilePreferences' : 'preferences'],
    queryFn: () =>
      settings.get<DesktopPreferences>(mobile ? 'ui.mobilePreferences' : 'ui.preferences'),
    networkMode: 'always',
    enabled,
  });
}

const settingWrites = new Map<
  string,
  {
    tail: Promise<void>;
    saved: Record<string, unknown>;
    pending: number;
  }
>();

export function useSetDesktopPreferences(mobile = false) {
  const client = useQueryClient();
  const notify = useAppStore((s) => s.notify);
  async function writeSetting(key: string, queryKey: string, values: Record<string, unknown>) {
    // Reflect the gesture immediately. Serialize full-setting snapshots so rapid
    // changes cannot overwrite one another while native IPC is still in flight.
    const current = client.getQueryData<Record<string, unknown>>([queryKey]) || {};
    let queue = settingWrites.get(key);
    if (!queue) {
      queue = { tail: Promise.resolve(), saved: current, pending: 0 };
      settingWrites.set(key, queue);
    }
    if (!queue.pending) queue.saved = current;
    void client.cancelQueries({ queryKey: [queryKey] });
    const next = { ...current, ...values };
    const optimistic = client.setQueryData([queryKey], next);
    queue.pending++;
    const write = queue.tail.then(async () => {
      await settings.set(key, next);
    });
    queue.tail = write.catch(() => {});
    try {
      await write;
      queue.saved = next;
    } catch (e) {
      if (client.getQueryData([queryKey]) === optimistic)
        client.setQueryData([queryKey], queue.saved);
      notify((e as Error).message, 'error');
    } finally {
      queue.pending--;
      if (!queue.pending) {
        settingWrites.delete(key);
        void client.invalidateQueries({ queryKey: [queryKey] });
      }
    }
  }
  return function setPreference(values: Partial<DesktopPreferences>) {
    return mobile
      ? writeSetting('ui.mobilePreferences', 'ui.mobilePreferences', { ...values })
      : writeSetting('ui.preferences', 'preferences', { ...values });
  };
}

const corners = ['0% 0%', '100% 0%', '0% 100%', '100% 100%'];

export function useDesktopAppearance() {
  const preferences = useDesktopPreferences();
  const { theme, accentColor, reduceMotion } = preferences.data ?? {};
  const scheme = useThemeScheme(theme);
  const initialized = useRef(false);
  const transition = useRef<ViewTransition | null>(null);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const canAnimate =
      initialized.current &&
      !reduceMotion &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches &&
      !document.hidden;
    const apply = () => {
      applyUiAppearance(scheme, accentColor, canAnimate);
      const store = useAppStore.getState();
      if (store.theme !== scheme) store.setTheme(scheme);
    };
    const reveal =
      canAnimate &&
      root.dataset.theme !== scheme &&
      typeof document.startViewTransition === 'function';
    initialized.current = preferences.isSuccess;

    transition.current?.skipTransition();
    transition.current = null;
    if (!reveal) {
      delete root.dataset.themeReveal;
      root.style.removeProperty('--theme-reveal-origin');
      apply();
      return;
    }

    // Capturing the window freezes rendering. Let the marker and artwork settle first.
    const controls = document.querySelectorAll(
      '.dashboard-page:not([inert]) :is(.theme-switch, .theme-scene)',
    );
    if (!controls.length) {
      revealTheme(transition, apply);
      return;
    }
    let cancelled = false;
    const frame = requestAnimationFrame(() => {
      const transitions = Array.from(controls).flatMap((control) =>
        control
          .getAnimations({ subtree: true })
          .filter(
            (animation) =>
              animation instanceof CSSTransition &&
              (animation.transitionProperty === 'transform' ||
                animation.transitionProperty === 'd'),
          ),
      );
      void Promise.allSettled(transitions.map((animation) => animation.finished)).then(() => {
        if (!cancelled) revealTheme(transition, apply);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [scheme, accentColor, reduceMotion, preferences.isSuccess]);
}

function revealTheme(transition: { current: ViewTransition | null }, apply: () => void) {
  const root = document.documentElement;
  root.dataset.themeReveal = '';
  const corner = corners[Math.floor(Math.random() * corners.length)];
  root.style.setProperty('--theme-reveal-origin', corner);
  const radius = Math.hypot(innerWidth, innerHeight);
  const active = document.startViewTransition(() => {
    if (transition.current === active) flushSync(apply);
  });
  transition.current = active;
  void active.ready
    .then(() => {
      if (transition.current !== active) return;
      root.animate(
        { '--theme-reveal-radius': ['0px', `${radius}px`] },
        {
          pseudoElement: '::view-transition-image-pair(root)',
          duration: 420,
          easing: 'ease',
          fill: 'both',
        },
      );
    })
    .catch(() => {});
  const clear = () => {
    if (transition.current !== active) return;
    transition.current = null;
    delete root.dataset.themeReveal;
    root.style.removeProperty('--theme-reveal-origin');
  };
  void active.finished.then(clear, clear);
}
