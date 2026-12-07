import { useQuery } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { call } from './core';

export interface PrivacyProtection {
  idleMinutes: number | null;
  verifyPluginInstall: boolean;
  requireOnStartup: boolean;
}

export interface PrivacyPasswordStatus extends PrivacyProtection {
  enabled: boolean;
  locked: boolean;
  retrySeconds: number;
  attemptsRemaining: number | null;
}

export interface PrivacyPasswordVerification {
  accepted: boolean;
  status: PrivacyPasswordStatus;
  penaltySeconds: number;
}

export function privacyPasswordIncorrectMessage({
  status,
  penaltySeconds,
}: PrivacyPasswordVerification) {
  return status.attemptsRemaining
    ? `隐私密码错误。再输错 ${status.attemptsRemaining} 次将锁定 ${penaltySeconds} 秒。`
    : '隐私密码错误，请重试。';
}

export const privacyPasswordKey = ['privacy-password'];

export function readPrivacyPasswordStatus() {
  return call<PrivacyPasswordStatus>('privacy_password_status');
}

export function usePrivacyPasswordStatus() {
  return useQuery({
    queryKey: privacyPasswordKey,
    queryFn: readPrivacyPasswordStatus,
    enabled: isTauri(),
    staleTime: Infinity,
    networkMode: 'always',
  });
}

export function privacyPasswordErrorCode(error: unknown) {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}
