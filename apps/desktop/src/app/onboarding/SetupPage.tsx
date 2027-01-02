import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { ArrowRight, Check, ChevronLeft } from 'lucide-react';
import { Button } from '@islune/ui';
import { steps, type SetupStep } from './setup';
import { SetupArtwork } from './SetupArtwork';

interface Props {
  step: SetupStep;
  title: ReactNode;
  description: ReactNode;
  children?: ReactNode;
  artwork?: ReactNode;
  nextLabel?: string;
  busy?: boolean;
  disabled?: boolean;
  error?: string;
  onBack?: () => void;
  onNext: () => void;
}

export function SetupPage({
  step,
  title,
  description,
  children,
  artwork,
  nextLabel = '下一步',
  busy,
  disabled,
  error,
  onBack,
  onNext,
}: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const index = steps.indexOf(step);
  const welcome = step === 'welcome';
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [step]);
  return (
    <>
      <div className="setup-stage" data-step={step} key={step}>
        <div className="setup-copy">
          <h1 ref={heading} tabIndex={-1}>
            {title}
          </h1>
          <p>{description}</p>
          {children && (
            <div className="setup-options" data-tauri-drag-region="false">
              {children}
            </div>
          )}
          {error && (
            <p className="setup-error" role="alert">
              {error}
            </p>
          )}
        </div>
        {!welcome && (artwork ?? <SetupArtwork step={step} />)}
      </div>
      <footer className="setup-footer">
        <div
          className="setup-progress"
          role="progressbar"
          aria-label="初始化进度"
          aria-valuemin={1}
          aria-valuemax={steps.length}
          aria-valuenow={index + 1}
        >
          {steps.map((key, i) => (
            <span key={key} data-state={i === index ? 'current' : i < index ? 'done' : 'pending'} />
          ))}
        </div>
        <div className="setup-actions">
          {onBack && (
            <Button data-setup-back variant="ghost" disabled={busy} onClick={onBack}>
              <ChevronLeft size={16} aria-hidden />
              上一步
            </Button>
          )}
          <Button
            className="setup-next"
            variant="primary"
            disabled={disabled}
            busy={busy}
            onClick={onNext}
          >
            {nextLabel}
            {!busy &&
              (step === 'complete' ? (
                <Check size={17} aria-hidden />
              ) : (
                <ArrowRight size={16} aria-hidden />
              ))}
          </Button>
        </div>
      </footer>
    </>
  );
}
