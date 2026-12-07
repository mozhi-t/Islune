import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { listen } from '@tauri-apps/api/event';
import { Button, PageLoading, toast } from '@islune/ui';
import { PrivacyPasswordInput, type PasswordFeedback } from '../components/PrivacyPasswordInput';
import { call } from '../services/core';
import {
  privacyPasswordKey,
  privacyPasswordIncorrectMessage,
  readPrivacyPasswordStatus,
  usePrivacyPasswordStatus,
  type PrivacyPasswordStatus,
  type PrivacyPasswordVerification,
} from '../services/privacy-password';
import { useAppStore } from '../stores/app';

export function PrivacyGate({
  children,
  onStartupReady,
}: {
  children: ReactNode;
  onStartupReady?: () => void;
}) {
  const query = usePrivacyPasswordStatus();
  const client = useQueryClient();

  useEffect(() => {
    if (query.data?.locked || query.isError) onStartupReady?.();
  }, [onStartupReady, query.data?.locked, query.isError]);

  useEffect(() => {
    const subscription = listen<PrivacyPasswordStatus>('privacy-password-locked', ({ payload }) => {
      void client.cancelQueries({ queryKey: privacyPasswordKey }, { revert: false });
      client.setQueryData(privacyPasswordKey, payload);
    });
    return () => void subscription.then((unlisten) => unlisten());
  }, [client]);

  useEffect(() => {
    if (!query.data?.locked) return;
    useAppStore.setState({ commandOpen: false, captureOpen: false, toasts: [] });
    toast.clear();
    void client.cancelQueries({ predicate: (item) => item.queryKey[0] !== privacyPasswordKey[0] });
    client.removeQueries({ predicate: (item) => item.queryKey[0] !== privacyPasswordKey[0] });
  }, [client, query.data?.locked]);

  if (query.data?.locked) {
    return (
      <PrivacyLockScreen
        initial={query.data}
        onUnlock={(status) => client.setQueryData(privacyPasswordKey, status)}
        autoFocus={!onStartupReady}
      />
    );
  }
  if (query.isError) {
    return (
      <main className="privacy-lock-screen">
        <div>
          <h1>无法读取隐私密码状态</h1>
          <Button onClick={() => void query.refetch()}>重试</Button>
        </div>
      </main>
    );
  }
  return query.data ? (
    children
  ) : (
    <main className="privacy-lock-screen">
      <PageLoading label="正在读取隐私密码状态" />
    </main>
  );
}

function PrivacyLockScreen({
  initial,
  onUnlock,
  autoFocus,
}: {
  initial: PrivacyPasswordStatus;
  onUnlock: (status: PrivacyPasswordStatus) => void;
  autoFocus: boolean;
}) {
  const [retrySeconds, setRetrySeconds] = useState(initial.retrySeconds);
  const coolingDown = retrySeconds > 0;

  useEffect(() => {
    if (!coolingDown) return;
    let active = true;
    let timer: number;
    async function update() {
      try {
        const status = await readPrivacyPasswordStatus();
        if (!active) return;
        setRetrySeconds(status.retrySeconds);
        if (status.retrySeconds === 0) return;
      } catch {
        if (!active) return;
      }
      timer = window.setTimeout(() => void update(), 500);
    }
    void update();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [coolingDown]);

  async function verify(password: string): Promise<PasswordFeedback> {
    const result = await call<PrivacyPasswordVerification>('privacy_password_unlock', { password });
    const { accepted, status } = result;
    if (accepted) return { kind: 'success', complete: () => onUnlock(status) };
    if (status.retrySeconds) {
      return { kind: 'complete', complete: () => setRetrySeconds(status.retrySeconds) };
    }
    return {
      kind: 'incorrect',
      message: privacyPasswordIncorrectMessage(result),
    };
  }

  return (
    <main className="privacy-lock-screen">
      {coolingDown ? (
        <div>
          <p
            className="privacy-lock-screen__countdown"
            role="timer"
            aria-describedby="privacy-restart-note"
          >
            软件已锁定，请等待 {retrySeconds} 秒
          </p>
          <p id="privacy-restart-note">倒计时期间退出软件，重新打开后将从头计时</p>
        </div>
      ) : (
        <div className="privacy-lock-screen__content">
          <h1>输入隐私密码以进入软件</h1>
          <PrivacyPasswordInput
            label="隐私密码"
            successMessage="隐私密码正确"
            verify={verify}
            autoFocus={autoFocus}
          />
        </div>
      )}
    </main>
  );
}

export function ReportPrivacyActivity() {
  useEffect(() => {
    let last = -1000;
    function report(event: Event) {
      if (!event.isTrusted || performance.now() - last < 1000) return;
      last = performance.now();
      void call('privacy_password_activity').catch(() => {});
    }
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel'];
    for (const event of events) window.addEventListener(event, report, { passive: true });
    return () => {
      for (const event of events) window.removeEventListener(event, report);
    };
  }, []);
  return null;
}
