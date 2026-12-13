import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { scheduleIdlePreload } from '../../services/background-preload';
import { pluginOptionsQuery } from './plugin-management';

let startupChecked = false;

interface WarmingPage {
  key: string;
  intent: boolean;
}

export function usePluginPreloads(
  workspaceReady: boolean,
  enabled: boolean,
  officialKeys: readonly string[],
  otherPluginIds: readonly string[],
  activeKey?: string,
) {
  const client = useQueryClient();
  const [plan, setPlan] = useState<{
    officialKeys: readonly string[];
    otherPluginIds: readonly string[];
  }>();
  const [warming, setWarming] = useState<WarmingPage>();
  const [completed, setCompleted] = useState<string[]>([]);
  const pendingIntent = useRef<{ target: string; timer: number }>(undefined);
  const running = plan !== undefined && enabled;

  useEffect(() => {
    if (!workspaceReady || startupChecked) return;
    startupChecked = true;
    if (enabled) setPlan({ officialKeys, otherPluginIds });
  }, [workspaceReady, enabled, officialKeys, otherPluginIds]);

  useEffect(() => {
    if (!enabled && plan) {
      setPlan(undefined);
    }
    if (!enabled) {
      setWarming(undefined);
    }
  }, [enabled, plan]);

  function finish(page: WarmingPage) {
    setWarming((current) => (current === page ? undefined : current));
    setCompleted((keys) => (keys.includes(page.key) ? keys : [...keys, page.key]));
  }

  useEffect(() => {
    if (activeKey && officialKeys.includes(activeKey)) {
      setCompleted((keys) => (keys.includes(activeKey) ? keys : [...keys, activeKey]));
    }
    if (warming && (warming.key === activeKey || !officialKeys.includes(warming.key)))
      finish(warming);
  }, [activeKey, officialKeys, warming]);

  useEffect(() => {
    return () => {
      if (!pendingIntent.current) return;
      window.clearTimeout(pendingIntent.current.timer);
      pendingIntent.current = undefined;
    };
  }, [activeKey, enabled, workspaceReady]);

  useEffect(() => {
    if (!running || !plan || warming) return;
    const next = plan.officialKeys.find(
      (key) => key !== activeKey && officialKeys.includes(key) && !completed.includes(key),
    );
    if (next) {
      return scheduleIdlePreload(completed.length ? 150 : 350, () =>
        setWarming((current) => current ?? { key: next, intent: false }),
      );
    }
  }, [activeKey, completed, officialKeys, plan, running, warming]);

  useEffect(() => {
    if (!running || !plan?.otherPluginIds.length) return;
    const ids = plan.otherPluginIds;
    let cancelled = false;
    async function loadOptions() {
      for (const id of ids) {
        if (cancelled) return;
        await client.prefetchQuery({ ...pluginOptionsQuery(id), gcTime: 120_000 });
      }
    }
    const cancel = scheduleIdlePreload(350, () => void loadOptions());
    return () => {
      cancelled = true;
      cancel();
    };
  }, [client, plan, running]);

  return {
    warming:
      enabled && warming && warming.key !== activeKey && officialKeys.includes(warming.key)
        ? warming
        : undefined,
    finish,
    scheduleIntent(target: string, task: () => void) {
      if (!workspaceReady || !enabled || pendingIntent.current?.target === target) return;
      window.clearTimeout(pendingIntent.current?.timer);
      const timer = window.setTimeout(() => {
        pendingIntent.current = undefined;
        if (document.visibilityState === 'visible') task();
      }, 90);
      pendingIntent.current = { target, timer };
    },
    cancelIntent(target: string) {
      if (pendingIntent.current?.target !== target) return;
      window.clearTimeout(pendingIntent.current.timer);
      pendingIntent.current = undefined;
    },
    warmOnIntent(key: string) {
      setWarming((current) => (current?.key === key ? current : { key, intent: true }));
    },
  };
}
