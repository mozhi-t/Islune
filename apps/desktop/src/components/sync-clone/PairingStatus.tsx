import { useEffect, useState } from 'react';
import { Clock3, ShieldCheck } from 'lucide-react';
import { countdown } from './protocol';

export function useRemaining(expiresAt?: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);
  return expiresAt ? Math.max(0, Math.ceil(expiresAt - now / 1000)) : null;
}

export function Remaining({ seconds }: { seconds: number }) {
  return (
    <span className="clone-time" data-urgent={seconds <= 60 || undefined} role="timer">
      <Clock3 size={14} aria-hidden />
      剩余 {countdown(seconds)}
    </span>
  );
}

export function VerificationCode({ code, source }: { code: string; source?: boolean }) {
  return (
    <div className="clone-status">
      <ShieldCheck size={38} strokeWidth={1.6} aria-hidden />
      <h3>{source ? '有新设备请求加入' : '等待源设备授权'}</h3>
      <strong className="clone-code" aria-label={'核对码 ' + code}>
        {code.slice(0, 4)} {code.slice(4)}
      </strong>
      <p>
        {source
          ? '请确认新设备显示相同的核对码。允许后，这台设备将获得存储源访问凭据和根秘钥。'
          : '请在源设备上核对这组数字。两台设备显示一致时，在源设备上点击「允许连接」。'}
      </p>
      <p className="clone-warning">数字不一致或设备不属于你时，请立即取消。</p>
    </div>
  );
}
