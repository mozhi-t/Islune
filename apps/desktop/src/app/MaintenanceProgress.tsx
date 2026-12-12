import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ProgressBar } from '@islune/ui';
import { StorageDigits } from '../components/StorageDigits';

interface NumberRoll {
  value: string;
  frames?: string[];
  stepDuration?: number;
}

export function MaintenanceProgress({
  step,
  value,
  visible,
  reducedMotion,
  onSettled,
  inline = false,
}: {
  step: string;
  value: number | undefined;
  visible: boolean;
  reducedMotion: boolean;
  onSettled: (percent: number) => void;
  inline?: boolean;
}) {
  const fill = useRef<HTMLDivElement>(null);
  const animation = useRef<Animation | null>(null);
  const lastTarget = useRef<number | undefined>(undefined);
  const [roll, setRoll] = useState<NumberRoll | null>(null);
  const rolling = roll?.frames !== undefined;

  useLayoutEffect(
    () => () => {
      animation.current?.cancel();
      animation.current = null;
      lastTarget.current = undefined;
    },
    [],
  );

  useLayoutEffect(() => {
    const element = fill.current;
    if (!element) return;
    if (!visible || value === undefined) {
      animation.current?.cancel();
      animation.current = null;
      lastTarget.current = undefined;
      element.style.removeProperty('transform');
      setRoll(null);
      return;
    }

    // Let the current digits settle before rolling to the latest progress update.
    if (animation.current && !reducedMotion) return;
    if (!animation.current && lastTarget.current === value) return;

    const from = lastTarget.current ?? 0;
    const entering = lastTarget.current === undefined;
    lastTarget.current = value;
    animation.current?.cancel();
    const to = `scaleX(${value / 100})`;
    element.style.transform = to;

    if (reducedMotion || Math.abs(from - value) < 0.01) {
      animation.current = null;
      setRoll({ value: String(value) });
      onSettled(value);
      return;
    }

    const duration = entering ? 900 : value === 100 ? Math.max(300, 9 * (100 - from)) : 420;
    const steps = entering ? 4 : 2;
    setRoll({
      value: String(value),
      frames: Array.from({ length: steps + 1 }, (_, index) =>
        String(Math.round(from + ((value - from) * index) / steps)),
      ),
      stepDuration: duration / steps,
    });
    const current = element.animate([{ transform: `scaleX(${from / 100})` }, { transform: to }], {
      duration,
      easing:
        getComputedStyle(element).getPropertyValue('--ease-out-quad').trim() ||
        'cubic-bezier(0.25, 0.46, 0.45, 0.94)',
    });
    animation.current = current;
    void current.finished.then(
      () => {
        if (animation.current !== current) return;
        animation.current = null;
        setRoll({ value: String(value) });
        onSettled(value);
      },
      () => {},
    );
  }, [value, visible, reducedMotion, onSettled, rolling]);

  return (
    <div className="storage-maintenance__progress" data-inline={inline || undefined}>
      <div className="storage-maintenance__progress-label">
        {!inline && (
          <span id="storage-maintenance-step" role="status">
            {step}
          </span>
        )}
        <span
          aria-hidden="true"
          className="storage-maintenance__percent"
          data-roll={roll?.frames ? '' : undefined}
          style={
            {
              '--storage-progress-digit-step': roll?.stepDuration
                ? `${roll.stepDuration}ms`
                : undefined,
            } as CSSProperties
          }
        >
          {roll ? (
            <>
              <StorageDigits value={roll.value} frames={roll.frames ?? [roll.value]} />%
            </>
          ) : (
            '—'
          )}
        </span>
      </div>
      <ProgressBar
        aria-label={inline ? step : undefined}
        aria-labelledby={inline ? undefined : 'storage-maintenance-step'}
        isIndeterminate={value === undefined}
        value={value}
      >
        <ProgressBar.Track>
          <ProgressBar.Fill ref={fill} />
        </ProgressBar.Track>
      </ProgressBar>
    </div>
  );
}
