import { useId } from 'react';
import { Check, Mouse, MousePointerClick, Move } from 'lucide-react';
import { Button } from '@islune/ui';
import type { TourStep } from './tour';
import { useTourSpotlight } from './useTourSpotlight';
import '@islune/ui/recipes/product-tour.css';

interface SpotlightProps {
  covered?: boolean;
  step: TourStep;
  menu?: boolean;
  counter: string;
  first: boolean;
  last: boolean;
  back: () => void;
  finish: () => void;
  next: (missing: boolean) => void;
}

export function Spotlight({
  step,
  covered = false,
  menu = false,
  counter,
  first,
  last,
  back,
  finish,
  next,
}: SpotlightProps) {
  const mask = useId();
  const { frame, panel, missing } = useTourSpotlight(step, covered, menu, menu ? back : finish);
  const { action, title, text, target } = step;
  const centered = target === null;
  const Icon = action === 'remove' ? Move : action === 'context' ? Mouse : MousePointerClick;
  return (
    <div
      role="dialog"
      aria-label="新手教程"
      aria-hidden={covered || undefined}
      className="tour-overlay"
      inert={covered}
      data-action={action}
      data-menu={menu}
      data-missing={missing}
      data-centered={centered}
    >
      {!centered && (
        <svg aria-hidden>
          <mask id={mask}>
            <rect width="100%" height="100%" fill="white" />
            <rect data-tour-box="" fill="black" />
          </mask>
          <rect width="100%" height="100%" mask={`url(#${mask})`} />
          <rect data-tour-box="" />
          <rect data-tour-box="" ref={frame} className="tour-frame" />
        </svg>
      )}
      <div ref={panel} className="tour-panel" tabIndex={-1}>
        <div aria-live="polite" aria-atomic>
          {centered && <Check aria-hidden className="tour-check" />}
          <span>{counter}</span>
          <div key={target} className="tour-copy">
            <h2>{title}</h2>
            <p>{missing ? '这个入口暂时不可用，可以跳过这一项，继续了解其他功能。' : text}</p>
          </div>
        </div>
        <footer>
          {!centered && (
            <Button variant="ghost" onClick={finish}>
              跳过
            </Button>
          )}
          <Button disabled={first} onClick={back}>
            上一步
          </Button>
          {action && action !== 'explore' && !missing ? (
            <span className="tour-action">
              <Icon size={16} aria-hidden />
              {action === 'remove'
                ? '拖动或右键'
                : action === 'context'
                  ? '右键点击'
                  : '点击高亮处'}
            </span>
          ) : (
            <Button
              data-tour-next=""
              variant="primary"
              onClick={() => (last ? finish() : next(missing))}
            >
              {last ? '完成' : '下一步'}
            </Button>
          )}
        </footer>
      </div>
    </div>
  );
}
