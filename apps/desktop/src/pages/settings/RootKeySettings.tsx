import { useId, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { Copy, Download, Import, KeyRound, LockKeyhole } from 'lucide-react';
import { Button, Dialog, DialogFooter, Field, Input, SettingGroup, SettingRow } from '@islune/ui';
import { RootKeyText, needsProtectionPassphrase } from '../../components/RootKeyText';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { ProtectionPassphraseDialog } from './ProtectionPassphraseDialog';
import type { useSyncStatus } from './SyncSettings';
import { QueryError } from '../../components/QueryState';

type Panel = 'view' | 'import' | 'setup' | 'verify';

export function RootKeySettings({
  status,
  mobile = false,
}: {
  status: ReturnType<typeof useSyncStatus>;
  mobile?: boolean;
}) {
  const notify = useAppStore((store) => store.notify);
  const formId = useId();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [keyText, setKeyText] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const config = status.data?.config;
  const disabled = !config?.vaultId || !!busy;
  const passphraseSet = status.data?.keyProtection?.passphraseSet;
  const protectedImport = panel === 'import' && needsProtectionPassphrase(keyText);
  const canSubmit = !!keyText.trim() && (!protectedImport || !!passphrase);

  function close() {
    setPanel(null);
    setKeyText('');
    setPassphrase('');
    setError('');
  }

  async function run(operation: string, action: () => Promise<void>) {
    setBusy(operation);
    setError('');
    try {
      await action();
    } catch (reason) {
      if (panel) setError((reason as Error).message);
      else notify((reason as Error).message, 'error');
    } finally {
      setBusy('');
    }
  }

  async function importKey() {
    await call('recovery_import', {
      recoveryKey: keyText.trim(),
      passphrase: protectedImport ? passphrase : null,
    });
    notify('根秘钥已导入');
    close();
    await status.refetch();
  }

  async function saveFile() {
    if (mobile) {
      if (await call<boolean>('mobile_export_key')) notify('根秘钥已保存，请与备份文件分开保管');
      return;
    }
    const path = await save({
      defaultPath: 'Islune-root-key.txt',
      filters: [
        { name: '根秘钥', extensions: ['txt'] },
        { name: '兼容旧版的根秘钥', extensions: ['json'] },
      ],
    });
    if (!path) return;
    const content = path.toLowerCase().endsWith('.json')
      ? await call<string>('recovery_export', { passphrase: null, asJson: true })
      : keyText;
    await call('file_export', { path, content });
    notify('根秘钥已保存，请与备份文件分开保管');
  }

  return (
    <>
      <SettingGroup title="秘钥管理">
        {status.isError && (
          <QueryError retryVariant="outline" error={status.error} retry={status.refetch} />
        )}
        <SettingRow
          id="setting-export-recovery-key"
          title="根秘钥"
          description="用于加密数据库、同步数据和备份。请妥善保管，切勿泄露。"
        >
          <Button
            variant="outline"
            busy={busy === 'key-view'}
            disabled={disabled}
            onClick={() =>
              void run('key-view', async () => {
                setKeyText(await call<string>('recovery_export', { passphrase: null }));
                setPanel('view');
              })
            }
          >
            <KeyRound size={14} aria-hidden />
            查看秘钥
          </Button>
        </SettingRow>
        <SettingRow
          id="setting-protection-passphrase"
          title="保护口令"
          description="用于加密根秘钥。备份到云端后，可在其他设备输入保护口令获取根秘钥。"
        >
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() => setPanel(passphraseSet ? 'verify' : 'setup')}
          >
            <LockKeyhole size={14} aria-hidden />
            {passphraseSet ? '修改口令' : '设置口令'}
          </Button>
        </SettingRow>
        <SettingRow
          id="setting-import-recovery-key"
          title="导入根秘钥"
          description="粘贴当前数据库的根秘钥或旧版 JSON。"
        >
          <Button variant="outline" disabled={disabled} onClick={() => setPanel('import')}>
            <Import size={14} aria-hidden />
            导入根秘钥
          </Button>
        </SettingRow>
      </SettingGroup>
      {config && (panel === 'setup' || panel === 'verify') && (
        <ProtectionPassphraseDialog
          initialStep={panel}
          vaultId={config.vaultId}
          cloudEnabled={config.cloudKeyBackupEnabled ?? true}
          onClose={close}
          refresh={status.refetch}
        />
      )}
      <Dialog
        open={panel === 'view' || panel === 'import'}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        closeButtonVariant="outline"
        dismissable={!busy}
        title={panel === 'import' ? '导入根秘钥' : '根秘钥'}
        description={
          panel === 'import' ? '请输入当前数据库的完整根秘钥。也可以粘贴旧版 JSON。' : undefined
        }
      >
        {panel === 'view' ? (
          <>
            <div className="key-protection-form">
              <p role="note" className="root-key-warning">
                请勿将根秘钥上传到任何网站或发送给任何人。
                <br />
                持有根秘钥的人可以解密你的数据库、同步数据和备份。
              </p>
              <RootKeyText value={keyText} />
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={disabled}
                onClick={() => void run('key-file', saveFile)}
              >
                <Download size={14} aria-hidden />
                保存到文件
              </Button>
              <Button
                variant="outline"
                outlineTone="accent"
                disabled={disabled}
                onClick={() =>
                  void run('key-copy', async () => {
                    await navigator.clipboard.writeText(keyText);
                    notify('根秘钥已复制');
                  })
                }
              >
                <Copy size={14} aria-hidden />
                复制根秘钥
              </Button>
            </DialogFooter>
          </>
        ) : (
          panel === 'import' && (
            <form
              id={formId}
              className="key-protection-form"
              onInput={() => setError('')}
              onSubmit={(event) => {
                event.preventDefault();
                if (!disabled && canSubmit) void run('key-submit', importKey);
              }}
            >
              <RootKeyText value={keyText} disabled={disabled} onChange={setKeyText} />
              {mobile && (
                <Button
                  variant="outline"
                  disabled={disabled}
                  onClick={() =>
                    void run('key-read', async () => {
                      const value = await call<string | null>('mobile_read_key');
                      if (value) setKeyText(value);
                    })
                  }
                >
                  选择密钥文件
                </Button>
              )}
              {protectedImport && (
                <Field label="保护口令">
                  <Input
                    type="password"
                    autoComplete="off"
                    disabled={disabled}
                    value={passphrase}
                    onChange={(event) => setPassphrase(event.target.value)}
                  />
                </Field>
              )}
              <DialogFooter>
                <Button variant="outline" disabled={disabled} onClick={close}>
                  取消
                </Button>
                <Button
                  variant="outline"
                  outlineTone="accent"
                  form={formId}
                  type="submit"
                  disabled={disabled || !canSubmit}
                  busy={busy === 'key-submit'}
                >
                  导入根秘钥
                </Button>
              </DialogFooter>
            </form>
          )
        )}
        {error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}
      </Dialog>
    </>
  );
}
