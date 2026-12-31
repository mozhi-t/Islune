import { useContext, useEffect, useRef, useState } from 'react';
import { TourExitContext } from './tourSession';

// The marketplace is a separate, sometimes already open, webview. Send only
// a transient invitation on Browse. A new window asks again once it is ready.
const channelName = 'islune.marketplace.tour';

export function useMarketTourLauncher() {
  const touring = !!useContext(TourExitContext);
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (!touring) return;
    function stop() {
      channel.current?.postMessage('stop');
      channel.current?.close();
      channel.current = null;
    }
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [touring]);

  return () => {
    if (!touring || !window.BroadcastChannel) return;
    const link = (channel.current ??= new BroadcastChannel(channelName));
    link.onmessage = ({ data }) => {
      if (data === 'ready') link.postMessage('start');
    };
    link.postMessage('start');
  };
}

export function useMarketTour() {
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => {
    if (!window.BroadcastChannel) return;
    const channel = new BroadcastChannel(channelName);
    channel.onmessage = ({ data }) => {
      if (data === 'start') setStep(0);
      if (data === 'stop') setStep(null);
    };
    channel.postMessage('ready');
    return () => channel.close();
  }, []);
  return [step, setStep] as const;
}
