import { useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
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
}

export function startupAnimation(preferences?: DesktopPreferences | null): StartupAnimation {
  return preferences?.startupAnimation === 'particles' ? 'particles' : 'vivid';
}

export function useDesktopPreferences(enabled = true) {
  return useQuery({
    queryKey: ['preferences'],
    queryFn: () => settings.get<DesktopPreferences>('ui.preferences'),
    networkMode: 'always',
    enabled,
  });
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
  }, [scheme, accentColor, reduceMotion, preferences.isSuccess]);
}
