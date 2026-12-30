import { useLayoutEffect, useState } from 'react';
import { Clock3, ShieldCheck } from 'lucide-react';
import { useReducedUiMotion } from '@islune/ui';
import { RollingDigit } from '../RollingDigit';
import { countdown } from './protocol';

export function useRemaining(expiresAt?: number) {
  const [remaining, setRemaining] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!expiresAt) {
      setRemaining(null);
      return;
    }
    // Start at the actual deadline even if the dialog was open long before pairing.
    const deadline = expiresAt * 1000;
    let timer: number;
    function tick() {
      const ms = deadline - Date.now();
      setRemaining(Math.max(0, Math.ceil(ms / 1000)));
      if (ms > 0) timer = window.setTimeout(tick, ms % 1000 || 1000);
    }
    tick();
    return () => window.clearTimeout(timer);
  }, [expiresAt]);
  return remaining;
}

export function Remaining({ seconds }: { seconds: number }) {
  const time = countdown(seconds);
  const reduced = useReducedUiMotion();
  return (
    <span
      className="clone-time"
      data-urgent={seconds <= 60 || undefined}
      role="timer"
      aria-label={'剩余时间 ' + time}
    >
      <span className="clone-time-label" aria-hidden>
        <Clock3 size={15} />
        剩余时间
      </span>
      {/* Reset the previous glyphs when motion is re-enabled to avoid replaying old ticks. */}
      <span className="clone-time-value" key={reduced ? 'static' : 'rolling'} aria-hidden>
        {[...time].map((digit, index) =>
          digit === ':' ? digit : <RollingDigit key={index} value={digit} />,
        )}
      </span>
    </span>
  );
}

export function VerificationCode({
  code,
  source,
  preview,
}: {
  code: string;
  source?: boolean;
  preview?: boolean;
}) {
  return (
    <div className="clone-status">
      <ShieldCheck size={38} strokeWidth={1.6} aria-hidden />
      <h3>{source ? '有新设备请求加入' : '等待源设备授权'}</h3>
      <strong className="clone-code" aria-label={'核对码 ' + code}>
        {code.slice(0, 4)} {code.slice(4)}
      </strong>
      <p>
        {preview
          ? '这是演示核对码。正式配对时，请在两台设备上核对这组数字。'
          : source
            ? '请确认新设备显示相同的核对码。允许后，这台设备将获得存储源访问凭据和根秘钥。'
            : '请在源设备上核对这组数字。两台设备显示一致时，在源设备上点击「允许连接」。'}
      </p>
      <p className="clone-warning">数字不一致或设备不属于你时，请立即取消。</p>
    </div>
  );
}
