import { useContext, useLayoutEffect, useRef } from 'react';
import { Keyboard, MousePointerClick } from 'lucide-react';
import { Button } from '@islune/ui';
import { TourExitContext } from './tourSession';

interface PanelStep {
  target: string;
  title: string;
  text: string;
  action?: string;
  input?: boolean;
}

// Keep the coach inside HeroUI's focus scope, outside the scrollable list.
// A single outline can follow tabs, list viewports and the close button without
// covering choices or changing the modal's Escape and autofocus behaviour.
export function PanelTour({
  steps,
  index,
  onChange,
}: {
  steps: PanelStep[];
  index: number;
  onChange: (step: number) => void;
}) {
  const finish = useContext(TourExitContext);
  const frame = useRef<HTMLDivElement>(null);
  const { target, title, text, action, input } = steps[index];
  const Icon = input ? Keyboard : MousePointerClick;
  const moveFocus = useRef(false);
  function go(step: number) {
    moveFocus.current = true;
    onChange(step);
  }
  useLayoutEffect(() => {
    const box = frame.current!;
    const dialog = box.closest<HTMLElement>('.dialog-content')!;
    const item = dialog.querySelector<HTMLElement>(target);
    box.hidden = !item;
    if (!item) return;
    if (moveFocus.current) {
      // A navigation button can disappear when the next step needs a real
      // action. Never steal focus from a person already typing or filtering.
      moveFocus.current = false;
      const control = 'button:not(:disabled, [tabindex="-1"]), input, textarea, [tabindex="0"]';
      const next = action
        ? item.inert
          ? dialog.querySelector<HTMLElement>('.dialog-close')
          : item.matches(control)
            ? item
            : item.querySelector<HTMLElement>(control)
        : dialog.querySelector<HTMLElement>('.tour-hint [data-tour-next]');
      next?.focus();
    }
    const place = () => {
      const area = dialog.getBoundingClientRect();
      if (!area.width || !area.height) return;
      const rect = item.getBoundingClientRect();
      // The dialog scales during entry. Measure in its own coordinate space.
      const x = dialog.offsetWidth / area.width;
      const y = dialog.offsetHeight / area.height;
      const left = Math.max(3, (rect.left - area.left) * x - 4);
      const top = Math.max(3, (rect.top - area.top) * y - 4);
      const right = Math.min(dialog.offsetWidth - 3, (rect.right - area.left) * x + 4);
      const bottom = Math.min(dialog.offsetHeight - 3, (rect.bottom - area.top) * y + 4);
      box.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      box.style.width = right - left + 'px';
      box.style.height = bottom - top + 'px';
    };
    const observer = new ResizeObserver(place);
    observer.observe(dialog);
    observer.observe(item);
    place();
    return () => observer.disconnect();
  }, [target, action]);

  return (
    <>
      <div ref={frame} className="tour-panel-frame" aria-hidden />
      <div className="tour-hint" role="region" aria-label="新手教程">
        <div aria-live="polite" aria-atomic>
          <div className="tour-hint-heading">
            <span>
              新手教程 · {index + 1} / {steps.length}
            </span>
            <h3>{title}</h3>
          </div>
          <p key={target}>{text}</p>
        </div>
        <div className="tour-hint-controls">
          {finish && (
            <Button variant="ghost" title="跳过整个新手教程" onClick={finish}>
              跳过
            </Button>
          )}
          {index > 0 && <Button onClick={() => go(index - 1)}>上一步</Button>}
          {action ? (
            <span className="tour-action">
              <Icon size={16} aria-hidden />
              {action}
            </span>
          ) : (
            index < steps.length - 1 && (
              <Button data-tour-next="" variant="primary" onClick={() => go(index + 1)}>
                下一步
              </Button>
            )
          )}
        </div>
      </div>
    </>
  );
}
