import { isTauri } from '@tauri-apps/api/core';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { StartupScene } from '../../desktop/src/app/StartupGate';
import { startupAnimation, useDesktopPreferences } from '../../desktop/src/shell/appearance';

const LaunchReady = createContext<(() => void) | undefined>(undefined);
const motionKey = 'islune.mobile.launchMotion';

function cachedMotion() {
  try {
    return localStorage.getItem(motionKey);
  } catch {
    return null;
  }
}

// React mounts the real Android vault/lock/landing route in parallel with the
// intro. Only that route can signal readiness. Native plugin surfaces stay hidden.
export function MobileLaunch({ children }: { children: ReactNode }) {
  const workspace = useRef<HTMLDivElement>(null);
  const [done, setDone] = useState(() => !isTauri());
  const [started, setStarted] = useState(false);
  const [ready, setReady] = useState(false);
  const start = useCallback(() => setStarted(true), []);
  const finish = useCallback(() => setDone(true), []);
  const reveal = useCallback(() => setReady(true), []);
  const [initialMotion] = useState(cachedMotion);
  // Observe the unlocked workspace cache without reading the database before authentication.
  const preferences = useDesktopPreferences(false, true);
  const motion =
    preferences.data === undefined
      ? initialMotion
      : preferences.data?.reduceMotion
        ? 'reduced'
        : startupAnimation(preferences.data);

  useEffect(() => {
    if (!preferences.isSuccess || !motion) return;
    try {
      // Only the motion choice is needed before the next unlock.
      localStorage.setItem(motionKey, motion);
    } catch {
      // An unavailable WebView cache must not block startup.
    }
  }, [motion, preferences.isSuccess]);

  useEffect(() => {
    if (done || !ready) return;
    // A cancelled WebView animation may never deliver its finish event.
    const timer = window.setTimeout(finish, 5500);
    return () => window.clearTimeout(timer);
  }, [ready, done, finish]);

  return (
    <>
      <div ref={workspace} className="startup-workspace" inert={!done}>
        <LaunchReady.Provider value={done ? undefined : reveal}>{children}</LaunchReady.Provider>
      </div>
      {!done && (
        <StartupScene
          phase={!started ? 'intro' : ready ? 'reveal' : 'loading'}
          error=""
          animationStyle={motion === 'particles' ? 'particles' : 'vivid'}
          reduceMotion={motion === 'reduced'}
          workspace={workspace}
          onStart={start}
          onFinish={finish}
        />
      )}
    </>
  );
}

export function useLaunchReady(ready: boolean) {
  const signal = useContext(LaunchReady);
  useEffect(() => {
    if (ready) signal?.();
  }, [ready, signal]);
  return signal;
}
