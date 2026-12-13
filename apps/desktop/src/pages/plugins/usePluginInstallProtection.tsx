import { useEffect, useRef, useState } from 'react';
import {
  PrivacyPasswordDialog,
  type PasswordFeedback,
} from '../../components/PrivacyPasswordInput';
import { privacyPasswordErrorCode } from '../../services/privacy-password';

interface Challenge {
  install: (password?: string) => Promise<unknown>;
  resolve: (installed: boolean) => void;
  reject: (error: unknown) => void;
}

export function usePluginInstallProtection() {
  const [challenge, setChallenge] = useState<Challenge>();
  const active = useRef<Challenge>(undefined);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.resolve(false);
      active.current = undefined;
    };
  }, []);

  async function run(install: Challenge['install']): Promise<boolean> {
    try {
      await install();
      return true;
    } catch (error) {
      if (privacyPasswordErrorCode(error) !== 'PRIVACY_PASSWORD_REQUIRED') throw error;
      if (!mounted.current) return false;
      return new Promise((resolve, reject) => {
        const next = { install, resolve, reject };
        active.current = next;
        setChallenge(next);
      });
    }
  }

  function settle(installed: boolean, error?: unknown) {
    const current = active.current;
    if (!current) return;
    active.current = undefined;
    setChallenge(undefined);
    if (error !== undefined) current.reject(error);
    else current.resolve(installed);
  }

  const prompt = challenge && (
    <PrivacyPasswordDialog
      title="验证隐私密码"
      description="输入隐私密码以继续安装插件。"
      onClose={() => settle(false)}
      verify={async (password): Promise<PasswordFeedback> => {
        try {
          await challenge.install(password);
          return { kind: 'success', complete: () => settle(true) };
        } catch (error) {
          const code = privacyPasswordErrorCode(error);
          if (code === 'PRIVACY_PASSWORD_INCORRECT') {
            return { kind: 'incorrect', message: (error as Error).message };
          }
          return {
            kind: 'complete',
            complete: () => settle(false, code === 'PRIVACY_PASSWORD_LOCKED' ? undefined : error),
          };
        }
      }}
    />
  );

  return { run, prompt };
}
