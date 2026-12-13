import { AlertDialog as HeroAlertDialog, Modal as HeroModal } from '@heroui/react';
import { useImperativeHandle, useLayoutEffect, useRef, type ComponentProps, type Ref } from 'react';
import { useReducedUiMotion } from './reduced-motion';

type Size = { width: number; height: number };

function observeDialogSize(dialog: HTMLElement) {
  const easing =
    getComputedStyle(dialog).getPropertyValue('--ease-in-out').trim() ||
    'cubic-bezier(0.77, 0, 0.175, 1)';
  let target: Size | undefined;
  let animation: Animation | undefined;

  function measure(): Size {
    return { width: dialog.offsetWidth, height: dialog.offsetHeight };
  }

  function update() {
    // Measure the new intrinsic size without disturbing the animation's timeline.
    const effect = animation?.effect as KeyframeEffect | undefined;
    if (effect) effect.target = null;
    const next = measure();
    if (effect) effect.target = dialog;

    if (!next.width || !next.height) return;
    const previous = target;
    target = next;
    if (!previous || (next.width === previous.width && next.height === previous.height)) return;

    const from = animation ? measure() : previous;
    animation?.cancel();
    // The observer only tracks intrinsic changes, never the dimensions we animate.
    sizes.unobserve(dialog);
    const resize = dialog.animate(
      [from, next].map(({ width, height }) => ({
        boxSizing: 'border-box',
        width: `${width}px`,
        height: `${height}px`,
        minWidth: '0px',
        minHeight: '0px',
        maxWidth: '100vw',
        maxHeight: '100dvh',
      })),
      { duration: 200, easing, fill: 'backwards' },
    );
    animation = resize;
    resize.onfinish = () => {
      if (animation !== resize) return;
      animation = undefined;
      update();
      if (!animation) sizes.observe(dialog, { box: 'border-box' });
    };
  }

  const sizes = new ResizeObserver(update);
  sizes.observe(dialog, { box: 'border-box' });

  const content = new MutationObserver(() => {
    if (animation) update();
  });
  content.observe(dialog, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      'class',
      'style',
      'hidden',
      'open',
      'data-state',
      'data-open',
      'data-expanded',
    ],
  });
  window.addEventListener('resize', update);
  dialog.addEventListener('load', update, true);

  return () => {
    sizes.disconnect();
    content.disconnect();
    window.removeEventListener('resize', update);
    dialog.removeEventListener('load', update, true);
    animation?.cancel();
  };
}

function useDialogSizeRef(ref: Ref<HTMLElement> | undefined) {
  const dialog = useRef<HTMLElement>(null);
  const reducedMotion = useReducedUiMotion();
  useImperativeHandle(ref, () => dialog.current!, []);
  useLayoutEffect(() => {
    if (dialog.current && !reducedMotion) return observeDialogSize(dialog.current);
  }, [reducedMotion]);
  return dialog;
}

export function ResizingModalDialog({
  ref,
  ...props
}: ComponentProps<typeof HeroModal.Dialog> & { ref?: Ref<HTMLElement> }) {
  const dialog = useDialogSizeRef(ref);
  return <HeroModal.Dialog {...props} {...{ ref: dialog }} />;
}

export function ResizingAlertDialog({
  ref,
  ...props
}: ComponentProps<typeof HeroAlertDialog.Dialog> & { ref?: Ref<HTMLElement> }) {
  const dialog = useDialogSizeRef(ref);
  return <HeroAlertDialog.Dialog {...props} {...{ ref: dialog }} />;
}

export const Modal = Object.assign(
  (props: ComponentProps<typeof HeroModal>) => <HeroModal {...props} />,
  { ...HeroModal, Dialog: ResizingModalDialog },
);

export const AlertDialog = Object.assign(
  (props: ComponentProps<typeof HeroAlertDialog>) => <HeroAlertDialog {...props} />,
  { ...HeroAlertDialog, Dialog: ResizingAlertDialog },
);
