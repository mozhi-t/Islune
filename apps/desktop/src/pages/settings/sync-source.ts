import type { StorageSourceConfig, StorageSourceHealth } from './StorageSourceSettings';
import { call } from '../../services/core';
export interface Config extends StorageSourceConfig {
  vaultId: string;
  storageSourceEnabled: boolean;
  storageSourceVerification: StorageSourceHealth;
  enabled: boolean;
  syncIntervalMinutes: number;
  localBackupEnabled: boolean;
  localBackupIntervalHours: number;
  cloudKeyBackupEnabled: boolean;
  cloudBackupEnabled: boolean;
  cloudBackupIntervalHours: number;
}
export interface SyncStatus {
  config: Config;
  keyProtection: { passphraseSet: boolean; backedUp: boolean };
  configured: boolean;
  storageSourceHealth: StorageSourceHealth;
  deviceId: string;
  pendingChanges: number;
  conflicts: number;
  lastSyncAt: string | null;
  lastSyncIssues?: SyncIssueSummary | null;
  lastBackupAt: string | null;
  lastCloudBackupAt: string | null;
  localBackupError?: string | null;
  cloudBackupError?: string | null;
  error?: string;
}

export interface SyncIssueSummary {
  count: number;
  firstMessage: string;
}

export const syncStatusKey = ['sync.status'];
export function configureSyncSource(config: Config, accessKey = '', secretKey = '') {
  return call<SyncStatus>('sync_configure', {
    request: { config, accessKey: accessKey || null, secretKey: secretKey || null },
    preserveBackupSettings: true,
  });
}
