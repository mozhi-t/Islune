export type Direction = -1 | 1;

export function motionCurve(element: Element, token = '--ease-out') {
  return getComputedStyle(element).getPropertyValue(token).trim() || 'ease-out';
}

// Retarget an interrupted animation from the pixels currently on screen.
export function animateTo(
  element: HTMLElement,
  animations: Map<HTMLElement, Animation>,
  from: Keyframe,
  to: Keyframe,
  options: KeyframeAnimationOptions,
  intermediate: Keyframe[] = [],
) {
  const previous = animations.get(element);
  if (previous) {
    const style = getComputedStyle(element);
    from = Object.fromEntries(
      Object.keys(to).map((property) => [property, style.getPropertyValue(property)]),
    );
    previous.cancel();
  }
  const keyframes = previous ? [from, to] : [from, ...intermediate, to];
  const animation = element.animate(keyframes, { ...options, fill: 'both' });
  animations.set(element, animation);
  return animation;
}
