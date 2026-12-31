import { invoke } from '@tauri-apps/api/core';
import { Button, Checkbox, Field, Input, Select } from '@islune/ui';
import { ShieldCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { RootKeyText, needsProtectionPassphrase } from '../components/RootKeyText';
import SetupWizard from './onboarding/SetupWizard';
import './vault-locked.css';

interface Status {
  phase: 'starting' | 'locked';
  code: string;
  message: string;
  hasCloneLink?: boolean;
}

const remoteFields = [
  ['endpoint', 'Endpoint', 'url'],
  ['region', 'Region', 'text'],
  ['bucket', 'Bucket', 'text'],
  ['accessKey', 'Access Key', 'password'],
  ['secretKey', 'Secret Key', 'password'],
] as const;

export function VaultLocked() {
  const [cloneLink, setCloneLink] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [method, setMethod] = useState('paste');
  const [rootKey, setRootKey] = useState('');
  const needsPassphrase = method !== 'paste' || needsProtectionPassphrase(rootKey);
  const [passphrase, setPassphrase] = useState('');
  const [withBackup, setWithBackup] = useState(false);
  const [remote, setRemote] = useState({
    endpoint: '',
    region: '',
    bucket: '',
    accessKey: '',
    secretKey: '',
    pathStyle: false,
  });

  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const result = await invoke<Status>('vault_status');
        // Keep the current form and its busy indicator until the native handoff.
        if (active && result.phase === 'locked') {
          setStatus((current) =>
            current?.code === result.code && current.message === result.message ? current : result,
          );
        }
        if (active && result.code === 'VAULT_NEW' && result.hasCloneLink) {
          const link = await invoke<string | null>('sync_clone_link');
          if (active && link) setCloneLink((current) => current ?? link);
        }
      } catch {
        // The backend closes this window once the workspace is ready.
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 400);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  async function run(command: string, args?: Record<string, unknown>) {
    setError('');
    setBusy(true);
    try {
      await invoke(command, args);
    } catch (reason) {
      const failure = reason as { code?: string; message?: string };
      if (failure?.code !== 'RECOVERY_CANCELLED') {
        setError(failure?.message ?? '操作未完成，请重试。');
      }
    } finally {
      setBusy(false);
    }
  }

  if (!status) return null;
  const fresh = status.code === 'VAULT_NEW';
  return (
    <>
      {fresh && (
        <div hidden={recovering}>
          <SetupWizard
            mode="fresh"
            onRecover={() => setRecovering(true)}
            invitation={cloneLink}
            onDismissInvitation={() => setCloneLink(null)}
          />
        </div>
      )}
      {(!fresh || recovering) && (
        <main className="vault-locked">
          <header>
            <ShieldCheck aria-hidden size={26} />
            <h1>{fresh ? '恢复数据库' : '数据库已锁定'}</h1>
            <p role="status">{status.message}</p>
          </header>
          {error && (
            <p role="alert" className="vault-locked-error">
              {error}
            </p>
          )}
          <div className="vault-locked-actions">
            {fresh && (
              <Button variant="primary" disabled={busy} onClick={() => setRecovering(false)}>
                返回引导
              </Button>
            )}
            <Button disabled={busy} onClick={() => void run('vault_retry')}>
              重试解锁
            </Button>
            <Button variant="ghost" onClick={() => void run('application_exit')}>
              退出
            </Button>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void run('vault_recover', {
                fromFile: method === 'file',
                rootKey: method === 'paste' ? rootKey.trim() : null,
                withBackup,
                passphrase: needsPassphrase && passphrase ? passphrase : null,
                remote: method === 'remote' ? remote : null,
              }).finally(() => {
                setPassphrase('');
                setRootKey('');
                setRemote((value) => ({ ...value, accessKey: '', secretKey: '' }));
              });
            }}
          >
            <h2>恢复已有数据库</h2>
            <Field label="恢复方式">
              <Select
                value={method}
                onChange={(event) => {
                  setMethod(event.target.value);
                  setPassphrase('');
                  setRootKey('');
                  setError('');
                  setRemote((value) => ({ ...value, accessKey: '', secretKey: '' }));
                }}
                disabled={busy}
              >
                <option value="paste">粘贴根秘钥</option>
                <option value="file">根秘钥文件</option>
                <option value="local">使用保护口令解锁本机</option>
                <option value="remote">使用保护口令从云端获取根秘钥</option>
              </Select>
            </Field>
            {method === 'paste' && (
              <Field label="根秘钥">
                <RootKeyText value={rootKey} onChange={setRootKey} disabled={busy} />
              </Field>
            )}
            {needsPassphrase && (
              <Field label={method === 'file' ? '保护口令（仅加密文件需要）' : '保护口令'}>
                <Input
                  type="password"
                  required={method !== 'file'}
                  autoComplete="off"
                  value={passphrase}
                  onChange={(event) => setPassphrase(event.target.value)}
                  disabled={busy}
                />
              </Field>
            )}
            {method === 'remote' && (
              <div className="vault-locked-remote">
                {remoteFields.map(([key, label, type]) => (
                  <Field key={key} label={label}>
                    <Input
                      type={type}
                      required
                      autoComplete="off"
                      value={remote[key]}
                      onChange={(event) => setRemote({ ...remote, [key]: event.target.value })}
                      disabled={busy}
                    />
                  </Field>
                ))}
                <Checkbox
                  checked={remote.pathStyle}
                  disabled={busy}
                  onChange={(event) => setRemote({ ...remote, pathStyle: event.target.checked })}
                >
                  使用 Path-style
                </Checkbox>
              </div>
            )}
            <Checkbox
              checked={withBackup}
              disabled={busy}
              onChange={(event) => setWithBackup(event.target.checked)}
            >
              在新设备上同时恢复本地备份
            </Checkbox>
            {fresh && !withBackup && (
              <p className="vault-locked-hint">解锁后，可配置同步以接收已有数据。</p>
            )}
            <div>
              <Button
                type="submit"
                variant={fresh ? 'default' : 'primary'}
                disabled={busy || (method === 'paste' && !rootKey.trim())}
              >
                恢复并解锁
              </Button>
            </div>
          </form>
        </main>
      )}
    </>
  );
}
