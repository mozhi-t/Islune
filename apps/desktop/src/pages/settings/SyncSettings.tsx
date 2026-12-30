import { useState } from 'react';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { CopyPlus, RefreshCw, Upload } from 'lucide-react';
import { Button, confirmDialog, SettingGroup, SettingRow, Toggle } from '@islune/ui';
import { Link } from 'react-router';
import { BackupActions, snapshotLabel, type BackupEntry } from '../../components/BackupActions';
import { SyncClone } from '../../components/sync-clone/SyncClone';
import { NumberStepper } from '../../components/NumberStepper';
import { QueryError } from '../../components/QueryState';
import { flushSave, registerSave } from '../../services/autosave';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { useDeveloperOptions } from './DeveloperSettings';
import { StorageVerification } from './StorageVerification';
import {
  StorageSourceSettings,
  type StorageSourceConfig,
  type StorageSourceHealth,
} from './StorageSourceSettings';

interface Config extends StorageSourceConfig {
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
interface Status {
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
interface SyncIssueSummary {
  count: number;
  firstMessage: string;
}
interface SyncReport {
  issues: SyncIssueSummary | null;
}
interface Backup extends BackupEntry {
  path: string;
}
interface Conflict {
  id: string;
  adoptionLocal?: boolean;
  plugin_id?: string;
  record_id?: string;
  local_payload?: unknown;
  remote_payload?: unknown;
  [key: string]: unknown;
}

type BackupSchedule = Pick<
  Config,
  | 'localBackupEnabled'
  | 'localBackupIntervalHours'
  | 'cloudBackupEnabled'
  | 'cloudBackupIntervalHours'
>;
type BackupScheduleChange = {
  [K in keyof BackupSchedule]: { setting: K; value: BackupSchedule[K] };
}[keyof BackupSchedule];
type BackupScheduleUpdate = { vaultId: string; change: BackupScheduleChange };
type SyncIntervalUpdate = { vaultId: string; minutes: number };
const syncStatusKey = ['sync.status'];
const syncIntervalKey = ['sync.interval'];
const syncIntervalSaveId = 'sync.interval';
const backupScheduleKey = ['backup.schedule'];
const backupScheduleSaveId = 'backup.schedule';

export function useSyncStatus(enabled: boolean) {
  return useQuery({
    queryKey: syncStatusKey,
    queryFn: () => call<Status>('sync_status'),
    refetchInterval: 10000,
    enabled,
  });
}

function IntervalSetting({
  id,
  title,
  description,
  max,
  value,
  disabled,
  onCommit,
}: {
  id: string;
  title: string;
  description: string;
  max: number;
  value: number;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const [reset, setReset] = useState(0);
  function commit(next: number) {
    if (disabled) return;
    if (!Number.isInteger(next) || next < 1 || next > max) {
      setDraft(next);
      return;
    }
    setDraft(null);
    if (next !== value) onCommit(next);
  }
  const invalid = !disabled && draft !== null;
  const descriptionId = `${id}-description`;
  return (
    <SettingRow
      id={id}
      title={title}
      description={
        <span id={descriptionId}>{invalid ? `请输入 1 到 ${max} 之间的整数。` : description}</span>
      }
    >
      <NumberStepper
        key={reset}
        aria-label={title}
        aria-describedby={descriptionId}
        className="settings-interval-input"
        minValue={1}
        maxValue={max}
        isDisabled={disabled}
        isInvalid={invalid}
        autoFocus={reset > 0 && !disabled}
        value={disabled ? value : (draft ?? value)}
        commitBehavior="validate"
        onChange={commit}
        inputProps={{
          onKeyDownCapture(event) {
            if (event.key === 'Escape') {
              setDraft(null);
              setReset((previous) => previous + 1);
            }
          },
        }}
      />
    </SettingRow>
  );
}

export function SyncSettings({ status }: { status: ReturnType<typeof useSyncStatus> }) {
  const store = useAppStore();
  const client = useQueryClient();
  const developer = useDeveloperOptions();
  const previewMode = developer.data?.preview === true;
  const config = status.data?.config;
  const sourceVerified = config?.storageSourceVerification?.state === 'healthy';
  const canShare = !!status.data?.configured && sourceVerified;
  const sourceAvailable =
    !!status.data?.configured && !!config?.storageSourceEnabled && sourceVerified;
  const cloudBackupUnavailable = sourceVerified
    ? '存储源已停用。重新启用后即可修改云端备份设置。'
    : '请先验证存储源并完成首次同步，再设置云端备份。';
  const [cloning, setCloning] = useState(false);
  const [operation, setBusy] = useState('');
  const [verification, setVerification] = useState<'new' | 'resume' | 'preview' | null>(
    '__ISLUNE_STORAGE_ADOPTION__' in window ? 'resume' : null,
  );
  const [showRemote, setRemote] = useState(false);
  const remote = showRemote && sourceAvailable;
  const backups = useQuery({
    queryKey: ['backups', remote],
    queryFn: () => call<Backup[]>('backup_list', { remote }),
  });
  const conflicts = useQuery({
    queryKey: ['sync.conflicts'],
    queryFn: () => call<Conflict[]>('sync_conflicts'),
  });
  const syncIntervalSave = useMutation({
    mutationKey: syncIntervalKey,
    scope: { id: syncIntervalSaveId },
    mutationFn: ({ vaultId, minutes }: SyncIntervalUpdate) => {
      const latest = client.getQueryData<Status>(syncStatusKey)?.config;
      if (!latest || latest.vaultId !== vaultId)
        throw new Error('当前数据库已切换，请重新设置同步间隔。');
      return saveSync({ ...latest, syncIntervalMinutes: minutes });
    },
    onError: (error) => store.notify(`同步间隔保存失败。${error.message}`, 'error'),
  });
  const pendingSyncInterval = useMutationState({
    filters: { mutationKey: syncIntervalKey, status: 'pending' },
    select: ({ state }) => state.variables as SyncIntervalUpdate,
  })
    .filter(({ vaultId }) => vaultId === config?.vaultId)
    .at(-1);
  const busy = operation || (pendingSyncInterval ? syncIntervalSaveId : '');
  const backupSave = useMutation({
    mutationKey: backupScheduleKey,
    scope: { id: backupScheduleSaveId },
    mutationFn: (request: BackupScheduleUpdate) => call<Status>('backup_configure', { request }),
    onSuccess: async (result) => {
      await client.cancelQueries({ queryKey: syncStatusKey });
      client.setQueryData(syncStatusKey, result);
    },
    onError: (error) => store.notify(`备份设置保存失败。${error.message}`, 'error'),
  });
  const pendingBackupChanges = useMutationState({
    filters: { mutationKey: backupScheduleKey, status: 'pending' },
    select: ({ state }) => state.variables as BackupScheduleUpdate,
  }).filter((update) => update.vaultId === status.data?.config.vaultId);
  const backupConfig = pendingBackupChanges.reduce(
    (saved, { change }) => saved && { ...saved, [change.setting]: change.value },
    status.data?.config,
  );
  const passphraseSet = !!status.data?.keyProtection?.passphraseSet;
  const keyBackupEnabled = config?.cloudKeyBackupEnabled ?? true;
  const keyBackupPending =
    passphraseSet && keyBackupEnabled && sourceAvailable && !status.data?.keyProtection?.backedUp;
  async function setCloudKeyBackup(enabled: boolean) {
    if (!config || !passphraseSet || busy) return;
    setBusy('key-cloud');
    try {
      const saved = await call<Status>('recovery_set_cloud_backup', {
        vaultId: config.vaultId,
        enabled,
      });
      await client.cancelQueries({ queryKey: syncStatusKey });
      client.setQueryData(syncStatusKey, saved);
    } catch (reason) {
      store.notify((reason as Error).message, 'error');
      await status.refetch();
    } finally {
      setBusy('');
    }
  }
  function saveBackup(change: BackupScheduleChange) {
    if (!backupConfig) return;
    const completion = backupSave.mutateAsync({ vaultId: backupConfig.vaultId, change });
    const unregister = registerSave(backupScheduleSaveId, async () => {
      await completion;
    });
    void completion.then(unregister, unregister);
  }
  function saveSyncInterval(minutes: number) {
    if (!config) return;
    const completion = syncIntervalSave.mutateAsync(
      { vaultId: config.vaultId, minutes },
      { onSuccess: () => store.notify('同步间隔已保存') },
    );
    const unregister = registerSave(syncIntervalSaveId, async () => {
      await completion;
    });
    void completion.then(unregister, unregister);
  }
  async function run<T>(
    id: string,
    action: () => Promise<T>,
    success: string | ((result: T) => void) = '操作完成',
  ) {
    setBusy(id);
    try {
      const result = await action();
      if (typeof success === 'function') success(result);
      else store.notify(success);
      await status.refetch();
      await backups.refetch();
      await conflicts.refetch();
    } catch (e) {
      store.notify((e as Error).message, 'error');
      if (id === 'sync' || id === 'backup') await status.refetch();
      if (id === 'backup') await backups.refetch();
    } finally {
      setBusy('');
    }
  }
  async function saveSync(config: Config, accessKey = '', secretKey = '') {
    await flushSave(backupScheduleSaveId).catch(() => undefined);
    const result = await call<Status>('sync_configure', {
      request: { config, accessKey: accessKey || null, secretKey: secretKey || null },
      preserveBackupSettings: true,
    });
    await client.cancelQueries({ queryKey: syncStatusKey });
    client.setQueryData(syncStatusKey, result);
    return result;
  }
  async function toggleSource(enabled: boolean) {
    if (!config) return;
    if (
      !enabled &&
      !(await confirmDialog({
        title: '停用存储源？',
        description:
          '停用后，此设备会暂停同步和云端备份。停用期间的更改需要重新启用后才能同步到其他设备。',
        confirmLabel: '确认停用',
        variant: 'danger',
      }))
    )
      return;
    await run(
      'toggle-source',
      async () => {
        await saveSync({ ...config, storageSourceEnabled: enabled });
        if (!enabled) setRemote(false);
      },
      enabled ? '存储源已启用' : '存储源已停用',
    );
  }

  async function deleteSource() {
    if (
      !(await confirmDialog({
        title: '删除存储源？',
        description:
          '将移除此设备上的存储源配置和凭据，并停止同步和云端备份。重新连接时需要再次填写配置和凭据。',
        confirmLabel: '确认删除',
        variant: 'danger',
      }))
    )
      return;
    await run(
      'delete-source',
      async () => {
        await flushSave(backupScheduleSaveId).catch(() => undefined);
        await call('storage_source_delete');
        setRemote(false);
      },
      '存储源已删除',
    );
  }
  const lastSync = status.data?.lastSyncAt || '尚未同步';
  const lastSyncIssues = status.data?.lastSyncIssues;
  return (
    <>
      <section className="settings-panel surface sync-settings">
        <QueryError retryVariant="outline" error={status.error} retry={status.refetch} />
        <QueryError retryVariant="outline" error={developer.error} retry={developer.refetch} />
        {status.data && config && (
          <>
            <StorageSourceSettings
              config={config}
              configured={status.data.configured}
              health={status.data.storageSourceHealth ?? { state: 'unverified' }}
              enabled={sourceAvailable}
              verified={sourceVerified}
              busy={busy}
              verifyDisabled={!developer.isSuccess}
              onVerify={() => setVerification(previewMode ? 'preview' : 'new')}
              onToggle={(enabled) => void toggleSource(enabled)}
              onDelete={() => void deleteSource()}
              onSave={async (source, accessKey, secretKey, verify) => {
                if (verify && previewMode) return;
                setBusy(verify ? 'verify-source' : 'save-source');
                try {
                  await saveSync({ ...config, ...source }, accessKey, secretKey);
                  if (!verify) store.notify('存储源已保存');
                  void client.invalidateQueries({ queryKey: ['backups', true] });
                } finally {
                  setBusy('');
                }
              }}
            />
            <SettingGroup title="同步设置">
              <SettingRow
                id="setting-sync-enabled"
                title="自动同步"
                description={
                  sourceAvailable
                    ? '定期上传本机的更改，并接收其他设备的更改。'
                    : '配置并启用存储源后可使用自动同步。'
                }
              >
                <Toggle
                  checked={sourceAvailable && config.enabled}
                  disabled={!!busy || !sourceAvailable}
                  onChange={(enabled) =>
                    run(
                      'sync-schedule',
                      () => saveSync({ ...config, enabled }),
                      '自动同步设置已保存',
                    )
                  }
                />
              </SettingRow>
              <IntervalSetting
                id="setting-sync-interval"
                title="同步间隔（分钟）"
                description="控制开启自动同步后，系统多久检查一次变更。"
                max={1440}
                value={pendingSyncInterval?.minutes ?? config.syncIntervalMinutes}
                disabled={!!operation || !sourceAvailable}
                onCommit={saveSyncInterval}
              />
              <SettingRow
                id="setting-sync-clone"
                title="克隆同步配置"
                description="通过链接或二维码，让新设备加入已有同步。"
              >
                <Button
                  variant="outline"
                  disabled={!!busy || !!verification || developer.isLoading || developer.isError}
                  onClick={() => setCloning(true)}
                >
                  <CopyPlus size={14} aria-hidden /> 开始克隆
                </Button>
              </SettingRow>
            </SettingGroup>
          </>
        )}
        {status.data && (
          <SettingGroup
            title="同步状态"
            footer={`待上传 ${status.data.pendingChanges} 条 · 待处理冲突 ${status.data.conflicts} 条`}
          >
            <SettingRow
              id="setting-sync-now"
              title="上次同步"
              description={
                lastSyncIssues
                  ? `${lastSync} · ${lastSyncIssues.count} 项未完成。${lastSyncIssues.firstMessage}`
                  : lastSync
              }
            >
              <Button
                variant="outline"
                busy={busy === 'sync'}
                disabled={!!busy || !sourceAvailable}
                onClick={() =>
                  run(
                    'sync',
                    () => call<SyncReport>('sync_now'),
                    ({ issues }) => {
                      if (issues) store.notify(`同步部分完成，${issues.count} 项未完成`, 'info');
                      else store.notify('同步完成');
                    },
                  )
                }
              >
                <RefreshCw size={14} />
                立即同步
              </Button>
            </SettingRow>
            {status.data.error && <div className="error-panel">{status.data.error}</div>}
          </SettingGroup>
        )}
        {!!conflicts.data?.length && (
          <SettingGroup
            title="需要你决定的冲突"
            footer="双方版本均已保留。选择后会生成可同步的解决记录。"
            padded
          >
            {conflicts.data.map((c) => (
              <div
                key={c.id}
                style={{ borderTop: '1px solid var(--border)', paddingTop: 16, marginTop: 16 }}
              >
                <strong>
                  {(c.plugin_id ?? c.pluginId) === 'core.dashboard'
                    ? '主页布局'
                    : String(c.plugin_id ?? c.pluginId ?? '数据冲突')}
                </strong>
                <div className="form-grid" style={{ marginTop: 10 }}>
                  <div>
                    <span>{c.adoptionLocal ? '云端版本' : '当前版本'}</span>
                    <pre style={{ overflow: 'auto', maxHeight: 180 }}>
                      {JSON.stringify(c.local_payload ?? c.localPayload ?? c.local, null, 2)}
                    </pre>
                  </div>
                  <div>
                    <span>{c.adoptionLocal ? '迁移前的本地版本' : '传入版本'}</span>
                    <pre style={{ overflow: 'auto', maxHeight: 180 }}>
                      {JSON.stringify(c.remote_payload ?? c.remotePayload ?? c.remote, null, 2)}
                    </pre>
                  </div>
                </div>
                <div className="form-actions">
                  <Button
                    variant="outline"
                    disabled={!!busy}
                    onClick={() =>
                      run(
                        'conflict',
                        () => call('sync_resolve_conflict', { id: c.id, useRemote: false }),
                        c.adoptionLocal ? '已保留云端版本' : '已保留当前版本',
                      )
                    }
                  >
                    {c.adoptionLocal ? '保留云端版本' : '保留当前版本'}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!!busy}
                    onClick={() =>
                      run(
                        'conflict',
                        () => call('sync_resolve_conflict', { id: c.id, useRemote: true }),
                        c.adoptionLocal ? '已保留迁移前的本地版本' : '已采用传入版本',
                      )
                    }
                  >
                    {c.adoptionLocal ? '保留本地版本' : '采用传入版本'}
                  </Button>
                </div>
              </div>
            ))}
          </SettingGroup>
        )}
        {backupConfig && (
          <SettingGroup
            title="备份设置"
            action={pendingBackupChanges.length > 0 && <small role="status">正在保存…</small>}
          >
            <SettingRow
              id="setting-local-backup-enabled"
              title="自动本地备份"
              description="在数据目录的 backups 文件夹保存加密快照，可离线恢复。"
            >
              <Toggle
                checked={backupConfig.localBackupEnabled}
                onChange={(value) => saveBackup({ setting: 'localBackupEnabled', value })}
              />
            </SettingRow>
            <IntervalSetting
              id="setting-backup-interval"
              title="本地备份间隔（小时）"
              description="从上次成功的本地备份算起，到期后生成新快照。"
              max={720}
              value={backupConfig.localBackupIntervalHours}
              onCommit={(value) => saveBackup({ setting: 'localBackupIntervalHours', value })}
            />
            <SettingRow
              id="setting-cloud-backup-enabled"
              title="自动云端备份"
              description={
                sourceAvailable
                  ? '将加密快照上传到对象存储的 backups 目录，方便换机恢复。'
                  : cloudBackupUnavailable
              }
            >
              <Toggle
                checked={sourceAvailable && backupConfig.cloudBackupEnabled}
                disabled={!sourceAvailable}
                onChange={(value) => saveBackup({ setting: 'cloudBackupEnabled', value })}
              />
            </SettingRow>
            <IntervalSetting
              id="setting-cloud-backup-interval"
              title="云端备份间隔（小时）"
              description="从上次成功的云端备份算起，到期后上传新快照。"
              max={720}
              value={backupConfig.cloudBackupIntervalHours}
              disabled={!sourceAvailable}
              onCommit={(value) => saveBackup({ setting: 'cloudBackupIntervalHours', value })}
            />
            <SettingRow
              id="setting-cloud-key-backup"
              title="云端秘钥备份"
              description={
                !passphraseSet
                  ? '使用保护口令加密根秘钥，方便在其他设备上获取。'
                  : !keyBackupEnabled
                    ? '已停止上传，已有的云端副本会保留。'
                    : !sourceAvailable
                      ? '启用存储源后，自动备份加密的根秘钥。'
                      : keyBackupPending
                        ? '根秘钥已在本机加密，等待备份至当前存储源。'
                        : '将加密的根秘钥保存至当前存储源，方便在其他设备上获取。'
              }
            >
              <div className="key-protection-control">
                {!passphraseSet && (
                  <Link
                    className="key-passphrase-link"
                    to="/settings?section=privacy"
                    state={{ settingsTarget: 'setting-protection-passphrase' }}
                  >
                    未设置保护口令
                  </Link>
                )}
                {keyBackupPending && (
                  <Button
                    variant="outline"
                    disabled={!!busy}
                    onClick={() => void setCloudKeyBackup(true)}
                  >
                    重新备份
                  </Button>
                )}
                <Toggle
                  checked={passphraseSet && keyBackupEnabled}
                  disabled={!passphraseSet || !!busy}
                  onChange={setCloudKeyBackup}
                />
              </div>
            </SettingRow>
          </SettingGroup>
        )}
        {status.data && (
          <SettingGroup title="备份状态">
            <SettingRow
              id="setting-backup-now"
              title="手动备份"
              description={
                sourceAvailable
                  ? '将加密快照保存到本机，并上传到已配置的对象存储。'
                  : '将加密快照保存到本机。'
              }
            >
              <Button
                variant="outline"
                busy={busy === 'backup'}
                disabled={!!busy}
                onClick={() => run('backup', () => call('backup_now'), '备份已完成')}
              >
                <Upload size={14} />
                立即备份
              </Button>
            </SettingRow>
            <SettingRow title="上次本地备份" description={status.data.lastBackupAt || '尚未备份'} />
            {status.data.localBackupError && (
              <div className="error-panel">本地备份失败。{status.data.localBackupError}</div>
            )}
            <SettingRow
              title="上次云端备份"
              description={status.data.lastCloudBackupAt || '尚未备份'}
            />
            {status.data.cloudBackupError && (
              <div className="error-panel">云端备份失败。{status.data.cloudBackupError}</div>
            )}
          </SettingGroup>
        )}
        <SettingGroup
          id="setting-backup-history"
          title="历史备份"
          action={
            <Button
              variant="outline"
              disabled={!sourceAvailable}
              onClick={() => setRemote((value) => !value)}
            >
              {remote ? '查看本地备份' : '查看云端备份'}
            </Button>
          }
          padded={!backups.data?.length}
        >
          <QueryError retryVariant="outline" error={backups.error} retry={backups.refetch} />
          {backups.data?.length ? (
            backups.data.map((b) => (
              <SettingRow
                key={b.id}
                title={new Date(b.createdAt).toLocaleString('zh-CN')}
                description={
                  b.snapshotKind
                    ? `${snapshotLabel(b.snapshotKind)} · 仅数据库 · ${(b.size / 1024 / 1024).toFixed(2)} MB`
                    : `${(b.size / 1024 / 1024).toFixed(2)} MB · ${remote ? '云端' : '本地'}加密备份`
                }
              >
                <BackupActions
                  backup={b}
                  disabled={!!busy}
                  onRestore={() =>
                    run(
                      'restore',
                      async () => {
                        await call('backup_restore', { path: b.path });
                        await client.invalidateQueries();
                      },
                      '备份已恢复',
                    )
                  }
                  onDeleteSnapshot={
                    remote
                      ? undefined
                      : () =>
                          run(
                            'deleteSnapshot',
                            () => call('backup_delete_snapshot', { backupId: b.id }),
                            '快照已删除',
                          )
                  }
                />
              </SettingRow>
            ))
          ) : (
            <p className="muted" style={{ padding: '20px 0' }}>
              尚无可用备份。
            </p>
          )}
        </SettingGroup>
      </section>
      {cloning && (
        <SyncClone
          mode={previewMode ? 'preview' : developer.data?.enabled ? 'developer' : 'live'}
          canShare={canShare}
          onClose={() => setCloning(false)}
        />
      )}
      {verification && (
        <StorageVerification
          cloudKeyBackupEnabled={config?.cloudKeyBackupEnabled ?? true}
          passphraseSet={!!status.data?.keyProtection?.passphraseSet}
          resume={verification === 'resume'}
          preview={verification === 'preview'}
          onClose={() => {
            if (verification === 'resume') {
              Reflect.deleteProperty(window, '__ISLUNE_STORAGE_ADOPTION__');
            }
            setVerification(null);
          }}
          onRefresh={() => {
            void status.refetch();
            void backups.refetch();
            void conflicts.refetch();
          }}
        />
      )}
    </>
  );
}
