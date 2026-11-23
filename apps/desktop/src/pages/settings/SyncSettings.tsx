import { Textarea } from '@islune/ui';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { open, save } from '@tauri-apps/plugin-dialog';
import { Download, KeyRound, RefreshCw, ShieldCheck, Upload } from 'lucide-react';
import {
  Button,
  confirmDialog,
  Dialog,
  DialogFooter,
  Field,
  Input,
  SettingGroup,
  SettingRow,
  Toggle,
} from '@islune/ui';
import { QueryError } from '../../components/QueryState';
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
  backupEnabled: boolean;
  syncIntervalMinutes: number;
  backupIntervalHours: number;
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
export function useSyncStatus(enabled: boolean) {
  return useQuery({
    queryKey: ['sync.status'],
    queryFn: () => call<Status>('sync_status'),
    refetchInterval: 10000,
    enabled,
  });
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
      if (id === 'sync') await status.refetch();
    } finally {
      setBusy('');
    }
  }
  function patch(values: Partial<Config>) {
    setConfig((v) => v && { ...v, ...values });
  }
  const lastSync = status.data?.lastSyncAt || '尚未同步';
  const lastSyncIssues = status.data?.lastSyncIssues;
  return (
    <>
      <section className="settings-panel surface">
        <p>本地数据始终可用。配置对象存储后，可启用加密备份与多设备同步。</p>
        <QueryError error={status.error} retry={status.refetch} />
        {config && (
          <>
            <SettingGroup title="对象存储" padded>
              <div className="form-grid">
                <Field
                  id="setting-sync-endpoint"
                  label="Endpoint"
                  hint="AWS、MinIO 或与区域对应的七牛 S3 服务域名"
                >
                  <Input
                    placeholder="https://s3.example.com"
                    value={config.endpoint}
                    onChange={(e) => patch({ endpoint: e.target.value })}
                  />
                </Field>
                <Field id="setting-sync-region" label="Region">
                  <Input
                    value={config.region}
                    onChange={(e) => patch({ region: e.target.value })}
                  />
                </Field>
                <Field id="setting-sync-bucket" label="Bucket" hint="七牛请填写 S3 空间名">
                  <Input
                    value={config.bucket}
                    onChange={(e) => patch({ bucket: e.target.value })}
                  />
                </Field>
                <Field id="setting-sync-prefix" label="存储路径前缀">
                  <Input
                    value={config.prefix}
                    onChange={(e) => patch({ prefix: e.target.value })}
                  />
                </Field>
              </div>
              <SettingRow
                id="setting-sync-path-style"
                title="Path-style 地址"
                description="MinIO 及部分兼容存储使用路径式 Bucket 地址"
              >
                <Toggle checked={config.pathStyle} onChange={(v) => patch({ pathStyle: v })} />
              </SettingRow>
            </SettingGroup>
            <SettingGroup title="访问凭据" padded>
              <div className="form-grid">
                <Field
                  id="setting-sync-access-key"
                  label="Access Key"
                  hint="仅写入系统安全凭据存储，留空保留现有值"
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
            </SettingGroup>
            <SettingGroup title="自动任务" padded>
              <SettingRow
                id="setting-sync-enabled"
                title="自动同步"
                description="交换每台设备的增量变更，保留并发修改版本"
              >
                <Toggle checked={config.enabled} onChange={(v) => patch({ enabled: v })} />
              </SettingRow>
              <SettingRow
                id="setting-cloud-backup-enabled"
                title="自动备份"
                description="默认每天创建一次一致性快照"
              >
                <Toggle
                  checked={config.backupEnabled}
                  onChange={(v) => patch({ backupEnabled: v })}
                />
              </SettingRow>
              <div className="form-grid" style={{ marginTop: 20 }}>
                <Field id="setting-sync-interval" label="同步间隔（分钟）">
                  <Input
                    type="number"
                    min={1}
                    max={1440}
                    value={config.syncIntervalMinutes}
                    onChange={(e) => patch({ syncIntervalMinutes: Number(e.target.value) })}
                  />
                </Field>
                <Field id="setting-backup-interval" label="备份间隔（小时）">
                  <Input
                    type="number"
                    min={1}
                    max={720}
                    value={config.backupIntervalHours}
                    onChange={(e) => patch({ backupIntervalHours: Number(e.target.value) })}
                  />
                </Field>
              </div>
            </SettingGroup>
            <div className="settings-config-actions">
              <Button
                id="setting-sync-test"
                busy={busy === 'test'}
                disabled={!!busy}
                onClick={() =>
                  run(
                    'test',
                    async () => {
                      await call('sync_configure', {
                        request: { config, accessKey: access || null, secretKey: secret || null },
                      });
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
              <Button
                id="setting-sync-save"
                variant="primary"
                busy={busy === 'save'}
                disabled={!!busy}
                onClick={() =>
                  run(
                    'save',
                    async () => {
                      await call('sync_configure', {
                        request: { config, accessKey: access || null, secretKey: secret || null },
                      });
                      setAccess('');
                      setSecret('');
                    },
                    '同步配置已保存',
                  )
                }
              >
                保存配置
              </Button>
            </div>
          </>
        )}
        {status.data && (
          <SettingGroup
            title="同步与备份状态"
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
            <SettingRow
              id="setting-backup-now"
              title="上次备份"
              description={status.data.lastBackupAt || '尚未备份'}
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
            {status.data.error && <div className="error-panel">{status.data.error}</div>}
          </SettingGroup>
        )}
        <SettingGroup
          title="恢复口令"
          description="恢复口令与随机恢复密钥可分别用于找回加密数据，请至少妥善保存其中一种。"
          padded
        >
          <Field
            id="setting-recovery-passphrase"
            label="恢复口令"
            hint="至少 12 个字符。新设备可在数据库启动页配置相同存储位置，并使用此口令恢复。"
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
            description="持有密钥即可解密备份，不包含 S3 凭据"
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
            description="用于恢复旧备份或连接另一台设备的同一份数据"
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
        {!!conflicts.data?.length && (
          <SettingGroup
            title="需要你决定的冲突"
            description="双方版本均已保留。选择后会生成可同步的解决记录。"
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
