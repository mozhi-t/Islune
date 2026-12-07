import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Description, InputOTP, Modal, REGEXP_ONLY_DIGITS, useReducedUiMotion } from '@islune/ui';
import { CircleCheck } from 'lucide-react';
import './privacy-password.css';

const digits = [0, 1, 2, 3, 4, 5];
const rays = [0, 45, 90, 135, 180, 225, 270, 315];

export type PasswordFeedback =
  | { kind: 'success'; complete: () => void }
  | { kind: 'incorrect'; message: string }
  | { kind: 'complete'; complete: () => void };

type VerifyPassword = (password: string) => Promise<PasswordFeedback>;
type Phase = 'entry' | 'pending' | 'success' | 'incorrect';

export function PrivacyPasswordInput({
  label,
  successMessage,
  verify,
  onBusyChange,
  autoFocus = true,
}: {
  label: string;
  successMessage?: string;
  verify: VerifyPassword;
  onBusyChange?: (busy: boolean) => void;
  autoFocus?: boolean;
}) {
  const [value, setValue] = useState('');
  const [phase, setPhase] = useState<Phase>('entry');
  const [error, setError] = useState('');
  const feedbackId = useId();
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const live = useRef(false);
  const timer = useRef<number>(undefined);
  const reduced = useReducedUiMotion();
  const showSuccessCheck = !!successMessage;

  useLayoutEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);

  function reset() {
    pending.current = false;
    onBusyChange?.(false);
    setValue('');
    setPhase('entry');
    input.current?.focus();
  }

  async function submit(password: string) {
    if (pending.current) return;
    pending.current = true;
    onBusyChange?.(true);
    setPhase('pending');
    try {
      const result = await verify(password);
      if (!live.current) return;
      if (result.kind === 'complete') {
        result.complete();
        return;
      }
      setPhase(result.kind);
      if (result.kind === 'incorrect') {
        setError(result.message);
        timer.current = window.setTimeout(reset, reduced ? 160 : 300);
      } else {
        timer.current = window.setTimeout(
          result.complete,
          reduced ? 160 : showSuccessCheck ? 500 : 280,
        );
      }
    } catch (failure) {
      if (!live.current) return;
      setError(failure instanceof Error ? failure.message : '操作失败，请重试。');
      reset();
    }
  }

  return (
    <div
      className="privacy-password-entry"
      data-phase={phase}
      data-success-check={showSuccessCheck || undefined}
    >
      <div className="privacy-password-control">
        <div className="privacy-password-cards">
          <InputOTP
            ref={input}
            type="password"
            autoComplete="off"
            inputMode="numeric"
            aria-label={label}
            aria-describedby={feedbackId}
            aria-invalid={!!error}
            variant="primary"
            maxLength={digits.length}
            pattern={REGEXP_ONLY_DIGITS}
            pushPasswordManagerStrategy="none"
            readOnly={phase !== 'entry'}
            value={value}
            onChange={(next) => {
              if (pending.current) return;
              setError('');
              setValue(next);
            }}
            onComplete={(password) => void submit(password)}
          >
            <InputOTP.Group aria-hidden="true">
              {digits.map((index) => (
                <InputOTP.Slot
                  key={index}
                  index={index}
                  data-masked={
                    index < value.length - 1 ||
                    (index < value.length && phase !== 'entry') ||
                    undefined
                  }
                  style={{
                    transitionDelay:
                      phase === 'success' && !showSuccessCheck && !reduced
                        ? `${index * 24}ms`
                        : undefined,
                  }}
                />
              ))}
            </InputOTP.Group>
          </InputOTP>
        </div>
        {showSuccessCheck && phase === 'success' && (
          <div className="privacy-password-check" aria-hidden="true">
            <CircleCheck size={26} strokeWidth={1.8} />
            {rays.map((angle) => (
              <span key={angle} className="privacy-password-ray" style={{ rotate: `${angle}deg` }}>
                <span />
              </span>
            ))}
          </div>
        )}
      </div>
      <p id={feedbackId} className="privacy-password-feedback" role="status">
        {phase === 'success' && showSuccessCheck ? (
          <span className="sr-only">{successMessage}</span>
        ) : (
          error
        )}
      </p>
    </div>
  );
}

export function PrivacyPasswordDialog({
  title,
  description,
  successMessage,
  verify,
  onClose,
}: {
  title: string;
  description: string;
  successMessage?: string;
  verify: VerifyPassword;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const descriptionId = useId();
  return (
    <Modal>
      <Modal.Backdrop
        isOpen
        isDismissable={!busy}
        isKeyboardDismissDisabled={busy}
        onOpenChange={(open) => {
          if (!open && !busy) onClose();
        }}
      >
        <Modal.Container placement="center" size="sm">
          <Modal.Dialog aria-describedby={descriptionId}>
            <Modal.CloseTrigger aria-label="关闭" isDisabled={busy} />
            <Modal.Header>
              <Modal.Heading>{title}</Modal.Heading>
              <Description id={descriptionId}>{description}</Description>
            </Modal.Header>
            <Modal.Body>
              <PrivacyPasswordInput
                label={title}
                successMessage={successMessage}
                verify={verify}
                onBusyChange={setBusy}
              />
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
