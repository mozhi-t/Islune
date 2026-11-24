import { useEffect, useState } from 'react';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { save } from '@tauri-apps/plugin-dialog';
import { Download, KeyRound, RefreshCw, Upload } from 'lucide-react';
import {
  Button,
  confirmDialog,
  Dialog,
  DialogFooter,
  Field,
  Input,
  SettingGroup,
  SettingRow,
  Textarea,
  Toggle,
} from '@islune/ui';
import { QueryError } from '../../components/QueryState';
import { flushSave, registerSave } from '../../services/autosave';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';

interface Config {
  vaultId: string;
  endpoint: string;
  region: string;
  bucket: string;
  prefix: string;
  pathStyle: boolean;
  enabled: boolean;
  syncIntervalMinutes: number;
  localBackupEnabled: boolean;
  localBackupIntervalHours: number;
  cloudBackupEnabled: boolean;
  cloudBackupIntervalHours: number;
}
interface Status {
  config: Config;
  configured: boolean;
  deviceId: string;
  phase: string;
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
interface Backup {
  id: string;
  path: string;
  createdAt: string;
  size: number;
}
interface Conflict {
  id: string;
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
const syncStatusKey = ['sync.status'];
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
  onCommit,
}: {
  id: string;
  title: string;
  description: string;
  max: number;
  value: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  function commit() {
    if (draft === null) return;
    const next = Number(draft);
    if (!Number.isInteger(next) || next < 1 || next > max) {
      setInvalid(true);
      return;
    }
    setDraft(null);
    setInvalid(false);
    if (next !== value) onCommit(next);
  }
  return (
    <SettingRow
      id={id}
      title={title}
      description={invalid ? `请输入 1 到 ${max} 之间的整数。` : description}
    >
      <Input
        aria-label={title}
        aria-invalid={invalid || undefined}
        className="settings-interval-input"
        type="number"
        min={1}
        max={max}
        value={draft ?? value}
        onChange={(event) => {
          setDraft(event.target.value);
          setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          } else if (event.key === 'Escape') {
            setDraft(null);
            setInvalid(false);
          }
        }}
      />
    </SettingRow>
  );
}

export function SyncSettings({ status }: { status: ReturnType<typeof useSyncStatus> }) {
  const store = useAppStore();
  const client = useQueryClient();
  const [config, setConfig] = useState<Config | null>(null);
  const [access, setAccess] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState('');
  const [keyOpen, setKeyOpen] = useState(false);
  const [keyText, setKeyText] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [remote, setRemote] = useState(false);
  const backups = useQuery({
    queryKey: ['backups', remote],
    queryFn: () => call<Backup[]>('backup_list', { remote }),
  });
  const conflicts = useQuery({
    queryKey: ['sync.conflicts'],
    queryFn: () => call<Conflict[]>('sync_conflicts'),
  });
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
  function saveBackup(change: BackupScheduleChange) {
    if (!backupConfig) return;
    const completion = backupSave.mutateAsync({ vaultId: backupConfig.vaultId, change });
    const unregister = registerSave(backupScheduleSaveId, async () => {
      await completion;
    });
    void completion.then(unregister, unregister);
  }
  useEffect(() => {
    if (status.data && !config) setConfig(status.data.config);
  }, [status.data, config]);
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
  function patch(values: Partial<Config>) {
    setConfig((v) => v && { ...v, ...values });
  }
  async function saveSync(config: Config) {
    await flushSave(backupScheduleSaveId).catch(() => undefined);
    await call('sync_configure', {
      request: { config, accessKey: access || null, secretKey: secret || null },
      preserveBackupSettings: true,
    });
  }
  const lastSync = status.data?.lastSyncAt || '尚未同步';
  const lastSyncIssues = status.data?.lastSyncIssues;
  return (
    <>
      <section className="settings-panel surface sync-settings">
        <p>多设备同步与云端备份共用对象存储。本地备份可以离线运行。</p>
        <QueryError error={status.error} retry={status.refetch} />
        {config && (
          <>
            <SettingGroup title="对象存储" padded>
              <div className="form-grid">
                <Field
                  id="setting-sync-endpoint"
                  label="Endpoint"
                  hint="同步与云端备份连接的服务端点。七牛请填写对应区域的 S3 域名。"
                >
                  <Input
                    placeholder="https://s3.example.com"
                    value={config.endpoint}
                    onChange={(e) => patch({ endpoint: e.target.value })}
                  />
                </Field>
                <Field id="setting-sync-region" label="Region" hint="填写存储桶所在的区域。">
                  <Input
                    value={config.region}
                    onChange={(e) => patch({ region: e.target.value })}
                  />
                </Field>
                <Field
                  id="setting-sync-bucket"
                  label="Bucket"
                  hint="指定存放数据的存储桶。七牛请填写 S3 空间名。"
                >
                  <Input
                    value={config.bucket}
                    onChange={(e) => patch({ bucket: e.target.value })}
                  />
                </Field>
                <Field
                  id="setting-sync-prefix"
                  label="存储路径前缀"
                  hint="指定存储桶中用于存放当前数据库数据的路径。"
                >
                  <Input
                    value={config.prefix}
                    onChange={(e) => patch({ prefix: e.target.value })}
                  />
                </Field>
              </div>
              <SettingRow
                id="setting-sync-path-style"
                title="Path-style 地址"
                description="将 Bucket 名放在 URL 路径中，适用于 MinIO 等兼容服务。"
              >
                <Toggle checked={config.pathStyle} onChange={(v) => patch({ pathStyle: v })} />
              </SettingRow>
            </SettingGroup>
            <SettingGroup title="访问凭据" padded>
              <div className="form-grid">
                <Field
                  id="setting-sync-access-key"
                  label="Access Key"
                  hint="用于访问存储桶，仅保存在此设备上。留空会沿用已保存的值。"
                >
                  <Input
                    autoComplete="off"
                    value={access}
                    onChange={(e) => setAccess(e.target.value)}
                  />
                </Field>
                <Field id="setting-sync-secret-key" label="Secret Key">
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                  />
                </Field>
              </div>
              <div className="form-actions">
                <Button
                  id="setting-sync-test"
                  busy={busy === 'test'}
                  disabled={!!busy}
                  onClick={() =>
                    run(
                      'test',
                      async () => {
                        await saveSync(config);
                        const result = await call<{ success: boolean; message: string }>(
                          'sync_test_connection',
                        );
                        if (!result.success) throw new Error(result.message);
                        setAccess('');
                        setSecret('');
                      },
                      '连接测试通过',
                    )
                  }
                >
                  测试连接
                </Button>
              </div>
            </SettingGroup>
            <SettingGroup title="同步设置">
              <SettingRow
                id="setting-sync-enabled"
                title="自动同步"
                description="定期上传本机的更改，并接收其他设备的更改。"
              >
                <Toggle checked={config.enabled} onChange={(v) => patch({ enabled: v })} />
              </SettingRow>
              <IntervalSetting
                id="setting-sync-interval"
                title="同步间隔（分钟）"
                description="控制开启自动同步后，系统多久检查一次变更。"
                max={1440}
                value={config.syncIntervalMinutes}
                onCommit={(value) => patch({ syncIntervalMinutes: value })}
              />
            </SettingGroup>
            <div className="settings-config-actions">
              <Button
                id="setting-sync-save"
                variant="primary"
                busy={busy === 'save'}
                disabled={!!busy}
                onClick={() =>
                  run(
                    'save',
                    async () => {
                      await saveSync(config);
                      setAccess('');
                      setSecret('');
                    },
                    '同步配置已保存',
                  )
                }
              >
                保存同步配置
              </Button>
            </div>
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
                busy={busy === 'sync'}
                disabled={!!busy || !status.data.configured}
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
                <strong>{String(c.plugin_id || c.pluginId || '数据冲突')}</strong>
                <div className="form-grid" style={{ marginTop: 10 }}>
                  <pre style={{ fontSize: 10, overflow: 'auto', maxHeight: 180 }}>
                    {JSON.stringify(c.local_payload ?? c.localPayload, null, 2)}
                  </pre>
                  <pre style={{ fontSize: 10, overflow: 'auto', maxHeight: 180 }}>
                    {JSON.stringify(c.remote_payload ?? c.remotePayload, null, 2)}
                  </pre>
                </div>
                <div className="form-actions">
                  <Button
                    disabled={!!busy}
                    onClick={() =>
                      run(
                        'conflict',
                        () => call('sync_resolve_conflict', { id: c.id, useRemote: false }),
                        '已保留当前版本',
                      )
                    }
                  >
                    保留当前版本
                  </Button>
                  <Button
                    disabled={!!busy}
                    onClick={() =>
                      run(
                        'conflict',
                        () => call('sync_resolve_conflict', { id: c.id, useRemote: true }),
                        '已采用传入版本',
                      )
                    }
                  >
                    采用传入版本
                  </Button>
                </div>
              </div>
            ))}
          </SettingGroup>
        )}
        <SettingGroup title="恢复口令" padded>
          <Field
            id="setting-recovery-passphrase"
            label="恢复口令"
            hint="至少 12 个字符。新设备可在启动页配置同一存储位置后使用口令恢复。口令和随机恢复密钥请至少妥善保存一种。"
          >
            <Input
              type="password"
              autoComplete="new-password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
            />
          </Field>
          <div className="form-actions">
            <Button
              disabled={!!busy || passphrase.length < 12}
              onClick={() =>
                run(
                  'unlock',
                  async () => {
                    await call('recovery_unlock', { passphrase });
                    setConfig(null);
                    setPassphrase('');
                  },
                  '已通过恢复口令解锁',
                )
              }
            >
              从云端口令解锁
            </Button>
            <Button
              variant="primary"
              disabled={!!busy || passphrase.length < 12}
              onClick={() =>
                run(
                  'passphrase',
                  async () => {
                    const r = await call<{ message: string }>('recovery_set_passphrase', {
                      passphrase,
                    });
                    store.notify(r.message);
                    setPassphrase('');
                  },
                  '恢复口令设置已处理',
                )
              }
            >
              设置恢复口令
            </Button>
          </div>
        </SettingGroup>
        <SettingGroup title="恢复密钥">
          <SettingRow
            id="setting-export-recovery-key"
            title="导出随机恢复密钥"
            description="可用于离线解密备份，请与备份文件分开保存。"
          >
            <Button
              disabled={!!busy}
              onClick={() =>
                run(
                  'key',
                  async () => {
                    setKeyText(await call<string>('recovery_export', { passphrase: null }));
                    setKeyOpen(true);
                  },
                  '请安全保管恢复密钥',
                )
              }
            >
              <KeyRound size={14} />
              查看密钥
            </Button>
          </SettingRow>
          <SettingRow
            id="setting-import-recovery-key"
            title="导入已有恢复密钥"
            description="可解密旧备份，或让此设备访问同一份加密数据。"
          >
            <Button
              disabled={!!busy}
              onClick={() => {
                setKeyText('');
                setKeyOpen(true);
              }}
            >
              导入密钥
            </Button>
          </SettingRow>
        </SettingGroup>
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
                status.data?.configured
                  ? '将加密快照上传到对象存储的 backups 目录，方便换机恢复。'
                  : '保存对象存储配置后，才能将加密快照上传到云端。'
              }
            >
              <Toggle
                checked={backupConfig.cloudBackupEnabled}
                onChange={(value) => saveBackup({ setting: 'cloudBackupEnabled', value })}
              />
            </SettingRow>
            <IntervalSetting
              id="setting-cloud-backup-interval"
              title="云端备份间隔（小时）"
              description="从上次成功的云端备份算起，到期后上传新快照。"
              max={720}
              value={backupConfig.cloudBackupIntervalHours}
              onCommit={(value) => saveBackup({ setting: 'cloudBackupIntervalHours', value })}
            />
          </SettingGroup>
        )}
        {status.data && (
          <SettingGroup title="备份状态">
            <SettingRow
              id="setting-backup-now"
              title="手动备份"
              description={
                status.data.configured
                  ? '将加密快照保存到本机，并上传到已配置的对象存储。'
                  : '将加密快照保存到本机。'
              }
            >
              <Button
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
            <Button variant="ghost" onClick={() => setRemote((value) => !value)}>
              {remote ? '查看本地备份' : '查看云端备份'}
            </Button>
          }
          padded={!backups.data?.length}
        >
          <QueryError error={backups.error} retry={backups.refetch} />
          {backups.data?.length ? (
            backups.data.map((b) => (
              <SettingRow
                key={b.id}
                title={new Date(b.createdAt).toLocaleString('zh-CN')}
                description={`${(b.size / 1024 / 1024).toFixed(2)} MB · ${remote ? '云端' : '本地'}加密备份`}
              >
                <Button
                  disabled={!!busy}
                  onClick={async () => {
                    const path = b.path;
                    if (
                      await confirmDialog({
                        title: '恢复这份备份？',
                        description: '将先备份当前数据，然后以此备份替换当前数据。',
                        confirmLabel: '恢复备份',
                      })
                    )
                      await run(
                        'restore',
                        async () => {
                          await call('backup_restore', { path });
                          await client.invalidateQueries();
                        },
                        '备份已恢复',
                      );
                  }}
                >
                  恢复
                </Button>
              </SettingRow>
            ))
          ) : (
            <p className="muted" style={{ padding: '20px 0' }}>
              尚无可用备份。
            </p>
          )}
        </SettingGroup>
      </section>
      <Dialog
        open={keyOpen}
        onOpenChange={setKeyOpen}
        title="恢复密钥"
        description="此内容可以解密你的个人数据。请保存到安全位置，不要发送给他人。"
      >
        <Textarea
          aria-label="恢复密钥内容"
          value={keyText}
          onChange={(e) => setKeyText(e.target.value)}
          style={{ minHeight: 180, fontFamily: 'monospace', fontSize: 10 }}
        />
        <DialogFooter>
          <Button
            disabled={!keyText || !!busy}
            onClick={async () => {
              const path = await save({
                defaultPath: 'Islune-recovery.txt',
                filters: [{ name: '恢复密钥', extensions: ['txt'] }],
              });
              if (path)
                await run(
                  'export',
                  () => call('file_export', { path, content: keyText }),
                  '密钥已导出',
                );
            }}
          >
            <Download size={14} />
            保存到文件
          </Button>
          <Button
            disabled={!keyText || !!busy}
            variant="primary"
            onClick={() =>
              run(
                'import',
                async () => {
                  await call('recovery_import', {
                    recoveryKey: keyText,
                    passphrase: passphrase || null,
                  });
                  setKeyOpen(false);
                  setKeyText('');
                  setConfig(null);
                },
                '恢复密钥已导入',
              )
            }
          >
            导入此密钥
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
