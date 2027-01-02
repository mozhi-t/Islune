import {
  Button,
  Dialog,
  DialogFooter,
  Field,
  Input,
  PageLoading,
  QueryError,
  SettingRow,
  Textarea,
} from '@islune/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { Bell, BellRing, Check, FolderOpen, ShieldCheck } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useIncomingClone } from '../../desktop/src/components/sync-clone/SyncClone';
import { useLaunchReady } from './MobileLaunch';
import { PrivacyGate } from '../../desktop/src/app/PrivacyGate';
import SetupWizard from '../../desktop/src/app/onboarding/SetupWizard';
import {
  defaults,
  pendingSetup,
  type SetupPreferences,
} from '../../desktop/src/app/onboarding/setup';
import { call, getSetting, HostError, preferenceKey, type Preferences } from './api';

type NotificationPermission = { enabled: boolean; exact?: boolean };
export function NotificationAccess({ details = false }: { details?: boolean }) {
  const [busy, setBusy] = useState<'notification' | 'alarm'>();
  const [error, setError] = useState('');
  const client = useQueryClient();
  const queryKey = ['mobile-notification-access'];
  const access = useQuery({
    queryKey,
    queryFn: () => call<NotificationPermission>('mobile_notifications', { request: false }),
    refetchOnWindowFocus: 'always',
  });
  async function request(exact = false) {
    setBusy(exact ? 'alarm' : 'notification');
    setError('');
    try {
      const result = await call<NotificationPermission>('mobile_notifications', {
        request: !exact,
        exact,
      });
      client.setQueryData(queryKey, result);
      if (!exact && !result.enabled) setError('尚未获得权限，可在系统设置中允许通知。');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(undefined);
    }
  }
  if (details) {
    return (
      <>
        <SettingRow
          id="setting-android-channel"
          title="系统通知"
          description="在系统通知栏显示 Islune 的提醒"
        >
          <Button
            variant="outline"
            aria-label={access.data?.enabled ? '已允许系统通知' : '允许系统通知'}
            disabled={!!busy || !access.isSuccess || access.data.enabled}
            busy={busy === 'notification'}
            onClick={() => void request()}
          >
            {access.data?.enabled ? '已允许' : '允许'}
          </Button>
        </SettingRow>
        <SettingRow id="setting-exact-alarm" title="准时提醒" description="允许在后台按时发送提醒">
          <Button
            variant="outline"
            aria-label={access.data?.exact ? '已允许准时提醒' : '设置准时提醒'}
            disabled={!!busy || !access.isSuccess || !!access.data.exact}
            busy={busy === 'alarm'}
            onClick={() => void request(true)}
          >
            {access.data?.exact ? '已允许' : '设置'}
          </Button>
        </SettingRow>
        {error && <p role="status">{error}</p>}
        <QueryError error={access.error} retry={access.refetch} />
      </>
    );
  }
  return (
    <div className="mobile-access">
      <Button
        variant="outline"
        disabled={access.data?.enabled || access.isPending}
        busy={!!busy}
        onClick={() => void request()}
      >
        {access.data?.enabled ? (
          <>
            <Check size={18} />
            已允许系统通知
          </>
        ) : (
          <>
            <Bell size={18} />
            允许系统通知
          </>
        )}
      </Button>
      {error && <p role="status">{error}</p>}
      <QueryError error={access.error} retry={access.refetch} />
    </div>
  );
}

const mobile = {
  notificationControl: <NotificationAccess />,
  notificationArtwork: (
    <div className="setup-art mobile-reminder-art" aria-hidden="true">
      <div className="setup-paper">
        <i />
        <i />
        <i />
      </div>
      <span className="setup-blue">
        <BellRing />
      </span>
    </div>
  ),
};
function Loader() {
  return (
    <main className="mobile-vault mobile-page">
      <PageLoading label="正在打开 Islune" />
    </main>
  );
}
function Workspace({ children, onTour }: { children: ReactNode; onTour: () => void }) {
  const client = useQueryClient();
  const setup = useQuery({
    queryKey: ['mobile-onboarding'],
    staleTime: Infinity,
    queryFn: async () => {
      const [completed, step, preferences, adopting] = await Promise.all([
        getSetting<boolean>('onboarding.completed'),
        getSetting<string>('onboarding.step'),
        getSetting<Preferences>(preferenceKey),
        call<unknown>('storage_adoption_status'),
      ]);
      if (adopting) Reflect.set(window, '__ISLUNE_STORAGE_ADOPTION__', true);
      client.setQueryData([preferenceKey], preferences);
      return { setup: pendingSetup(completed, step), preferences };
    },
  });
  const launching = useLaunchReady(setup.isError || !!setup.data?.setup);
  if (setup.isError)
    return (
      <main className="mobile-vault mobile-page">
        <QueryError error={setup.error} retry={setup.refetch} />
      </main>
    );
  if (!setup.data) return launching ? null : <Loader />;
  if (!setup.data.setup) return children;
  return (
    <SetupWizard
      mode="desktop"
      entry={setup.data.setup.step}
      initial={{ ...defaults, ...setup.data.preferences }}
      mobile={{ ...mobile, initialize: async () => {} }}
      onEnter={() => {
        client.setQueryData(['mobile-onboarding'], { ...setup.data, setup: null });
        void client.invalidateQueries({ queryKey: ['mobile-plugins'] });
        onTour();
      }}
    />
  );
}

export function Startup({ children, onTour }: { children: ReactNode; onTour: () => void }) {
  const [status, setStatus] = useState<'checking' | 'fresh' | 'failed' | 'ready'>('checking');
  const onStartupReady = useLaunchReady(status === 'failed' || status === 'fresh');
  const [error, setError] = useState('');
  const [recover, setRecover] = useState(false);
  const [invitation, dismiss] = useIncomingClone(status === 'fresh' && !recover);
  const [key, setKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [recoveryError, setRecoveryError] = useState('');
  async function retry() {
    setStatus('checking');
    try {
      await call('mobile_vault_open', { action: 'retry' });
      setStatus('ready');
    } catch (failure) {
      if (failure instanceof HostError && failure.code === 'VAULT_NEW') setStatus('fresh');
      else {
        setError((failure as Error).message);
        setStatus('failed');
      }
    }
  }
  useEffect(() => {
    if (isTauri()) void retry();
  }, []);
  async function initialize(firstRun: SetupPreferences, addSource: boolean) {
    await call('mobile_vault_open', { action: 'initialize', firstRun, addSource });
    setStatus('ready');
  }
  function close() {
    if (busy) return;
    setRecover(false);
    setKey('');
    setPassphrase('');
    setRecoveryError('');
  }
  async function restore(pickKey = false) {
    setBusy(true);
    setRecoveryError('');
    try {
      if (pickKey) {
        const text = await call<string | null>('mobile_read_key');
        if (text) setKey(text);
        return;
      }
      const opened = await call<boolean>('mobile_vault_open', {
        action: 'restore',
        recoveryKey: key.trim(),
        passphrase: passphrase || null,
      });
      if (opened) {
        setKey('');
        setPassphrase('');
        setStatus('ready');
      }
    } catch (failure) {
      setRecoveryError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (!isTauri())
    return (
      <main className="mobile-vault mobile-page">
        <h1>Islune</h1>
        <p>请在 Android 宿主内打开 Islune，以使用数据库和插件。</p>
      </main>
    );
  if (status === 'checking') return onStartupReady ? null : <Loader />;
  if (status === 'ready')
    return (
      <PrivacyGate onStartupReady={onStartupReady}>
        <Workspace onTour={onTour}>{children}</Workspace>
      </PrivacyGate>
    );
  return (
    <>
      {status === 'fresh' ? (
        <SetupWizard
          mode="fresh"
          invitation={invitation}
          onDismissInvitation={dismiss}
          mobile={{ ...mobile, initialize }}
          onRecover={() => setRecover(true)}
        />
      ) : (
        <main className="mobile-vault mobile-page">
          <ShieldCheck size={32} />
          <h1>无法打开数据库</h1>
          <p role="alert">{error}</p>
          <div className="mobile-inline-actions">
            <Button variant="primary" onClick={() => void retry()}>
              重试
            </Button>
            <Button onClick={() => setRecover(true)}>恢复备份</Button>
          </div>
        </main>
      )}
      <Dialog
        open={recover}
        onOpenChange={(v) => {
          if (!v) close();
        }}
        title="从备份恢复"
      >
        <form
          className="vault-form"
          onSubmit={(event) => {
            event.preventDefault();
            void restore();
          }}
        >
          <p>输入或导入根密钥，再选择对应的加密备份文件。</p>
          <Field label="根密钥">
            <Textarea
              value={key}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setKey(e.target.value)}
              required
            />
          </Field>
          <Button type="button" disabled={busy} onClick={() => void restore(true)}>
            <FolderOpen size={17} />
            选择密钥文件
          </Button>
          <Field label="恢复口令（如有）">
            <Input
              type="password"
              autoComplete="off"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
            />
          </Field>
          {recoveryError && (
            <p role="alert" className="mobile-error">
              {recoveryError}
            </p>
          )}
          <DialogFooter>
            <Button type="button" disabled={busy} onClick={close}>
              取消
            </Button>
            <Button variant="primary" type="submit" busy={busy} disabled={!key.trim()}>
              选择备份
            </Button>
          </DialogFooter>
        </form>
      </Dialog>
    </>
  );
}
