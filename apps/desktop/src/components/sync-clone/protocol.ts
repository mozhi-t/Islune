import { Channel } from '@tauri-apps/api/core';
import { call } from '../../services/core';
import type { SetupPreferences } from '../../app/onboarding/setup';

export const prefix = 'islune://sync/clone/v1/';
export function isCloneLink(text: string) {
  return (
    text.length <= 2048 &&
    text.startsWith(prefix) &&
    /^[A-Za-z0-9_-]+$/.test(text.slice(prefix.length))
  );
}

export function countdown(seconds: number) {
  const value = Math.max(0, Math.ceil(seconds));
  return [Math.floor(value / 60), value % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

export function canRetry(error: unknown) {
  const code = (error as { code?: string })?.code;
  return ![
    'PAIRING_EXPIRED',
    'PAIRING_CANCELLED',
    'PAIRING_REVOKE_PENDING',
    'PAIRING_URL_TOO_LONG',
    'PAIRING_TOO_LARGE',
    'PAIRING_CHANGED',
    'PAIRING_USED',
    'PAIRING_INVALID',
    'PAIRING_UNAVAILABLE',
    'PAIRING_VAULT_CHANGED',
    'PAIRING_NOT_CONFIGURED',
  ].includes(code ?? '');
}

export interface Invitation {
  id: string;
  expiresAt: number;
  link: string;
}
export type ShareStatus =
  { state: 'waiting' | 'delivering' | 'bound' } | { state: 'approval'; code: string };

export function share<T>(
  request:
    | { action: 'start' }
    | { action: 'poll' | 'cancel'; id: string }
    | { action: 'approve'; id: string; code: string },
) {
  return call<T>('sync_clone_share', { request });
}

export const stages = {
  connection: '正在验证存储源',
  bucket: '正在核对同步目录',
  key: '正在验证根秘钥',
  checkRoot: '正在检查本地数据',
  initialize: '正在使用根秘钥创建数据库',
  changeRoot: '正在准备更换根秘钥并迁移数据库',
  restart: '正在重启，随后将自动开始首次同步',
};
export type LocalData = 'merge' | 'discard';
type ReceiveRequest =
  | { action: 'connect'; link: string }
  | { action: 'poll' | 'cancel' }
  | { action: 'apply'; localData?: LocalData; firstRun?: SetupPreferences };

export function receive<T>(
  jobId: string,
  request: ReceiveRequest,
  onStage?: (step: string) => void,
) {
  const progress = new Channel<keyof typeof stages>();
  progress.onmessage = (step) => onStage?.(stages[step]);
  return call<T>('sync_clone_receive', { jobId, request, progress });
}
