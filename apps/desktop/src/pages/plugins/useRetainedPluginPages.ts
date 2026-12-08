import { useEffect, useState } from 'react';
import type { Location } from 'react-router';

const retentionTime = 10 * 60_000;
export const maxPluginPages = 5;

interface PluginVisit {
  key: string;
  pluginId: string;
  location: Location;
}

interface RetainedVisit extends PluginVisit {
  expiresAt: number;
}

export function useRetainedPluginPages(
  enabled: boolean,
  active: PluginVisit | undefined,
  available: ReadonlySet<string>,
  limit: number,
) {
  const [state, setState] = useState<{ active?: PluginVisit; recent: RetainedVisit[] }>({
    active,
    recent: [],
  });
  const changedPage = state.active?.key !== active?.key;
  const now = Date.now();
  let recent = enabled
    ? state.recent.filter(
        ({ key, pluginId, expiresAt }) =>
          pluginId !== active?.pluginId && available.has(key) && expiresAt > now,
      )
    : [];
  if (
    enabled &&
    changedPage &&
    state.active &&
    state.active.pluginId !== active?.pluginId &&
    available.has(state.active.key)
  ) {
    recent.unshift({ ...state.active, expiresAt: now + retentionTime });
  }
  recent = recent.slice(0, limit);
  // Keep the same component mounted on the render that switches the active route.
  if (
    changedPage ||
    state.active?.location !== active?.location ||
    recent.length !== state.recent.length ||
    recent.some((visit, index) => visit !== state.recent[index])
  ) {
    setState({ active, recent });
  }

  useEffect(() => {
    if (!state.recent.length) return;
    const firstExpiry = Math.min(...state.recent.map(({ expiresAt }) => expiresAt));
    let timer: number | undefined;
    function expire() {
      window.clearTimeout(timer);
      const now = Date.now();
      if (firstExpiry > now) {
        timer = window.setTimeout(expire, firstExpiry - now);
        return;
      }
      setState((previous) => {
        const stillRetained = previous.recent.filter(({ expiresAt }) => expiresAt > now);
        return stillRetained.length === previous.recent.length
          ? previous
          : { ...previous, recent: stillRetained };
      });
    }
    expire();
    window.addEventListener('focus', expire);
    document.addEventListener('visibilitychange', expire);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', expire);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [state.recent]);
  return recent;
}
