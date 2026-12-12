import { useSyncExternalStore } from 'react';

const motionPreference = '(prefers-reduced-motion: reduce)';

function subscribe(onChange: () => void) {
  const media = window.matchMedia(motionPreference);
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  media.addEventListener('change', onChange);
  return () => {
    media.removeEventListener('change', onChange);
    observer.disconnect();
  };
}

function snapshot() {
  return (
    window.matchMedia(motionPreference).matches ||
    document.documentElement.classList.contains('reduce-motion')
  );
}

export function useReducedUiMotion() {
  return useSyncExternalStore(subscribe, snapshot, () => true);
}
