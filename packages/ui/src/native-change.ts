import type { ChangeEvent, ChangeEventHandler, SyntheticEvent } from 'react';

export function retargetNativeEvent<E extends SyntheticEvent, T extends HTMLElement>(
  event: E,
  target: T,
): Omit<E, 'target' | 'currentTarget'> & {
  target: EventTarget & T;
  currentTarget: EventTarget & T;
} {
  return Object.assign(Object.create(event), {
    target,
    currentTarget: target,
    preventDefault: () => event.preventDefault(),
    stopPropagation: () => event.stopPropagation(),
  });
}

/** Adapt HeroUI value callbacks to the native event API exposed by the plugin SDK. */
export function notifyNativeChange<T extends HTMLInputElement | HTMLSelectElement>(
  target: T,
  handler?: ChangeEventHandler<T>,
) {
  if (!handler) return;
  const nativeEvent = new Event('change', { bubbles: true });
  const event: ChangeEvent<T> = {
    nativeEvent,
    target,
    currentTarget: target,
    bubbles: true,
    cancelable: false,
    defaultPrevented: false,
    eventPhase: 3,
    isTrusted: false,
    timeStamp: nativeEvent.timeStamp,
    type: 'change',
    preventDefault: () => nativeEvent.preventDefault(),
    stopPropagation: () => nativeEvent.stopPropagation(),
    isDefaultPrevented: () => nativeEvent.defaultPrevented,
    isPropagationStopped: () => nativeEvent.cancelBubble,
    persist: () => {},
  };
  handler(event);
}
