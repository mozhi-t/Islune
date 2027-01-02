import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, Cloud, MonitorSmartphone } from 'lucide-react';
import { Button, confirmDialog } from '@islune/ui';
import { call, settings } from '../../services/core';
import { JoinDialog } from '../../components/sync-clone/JoinDialog';
import { StorageSourceEditor } from '../../pages/settings/StorageSourceSettings';
import { StorageVerification } from '../../pages/settings/StorageVerification';
import {
  configureSyncSource,
  syncStatusKey,
  type SyncStatus,
} from '../../pages/settings/sync-source';
import { SetupPage } from './SetupPage';
import type { SetupMode, SetupPreferences, StoragePreview } from './setup';

const emptySource = {
  storageSourceName: '',
  endpoint: '',
  region: '',
  bucket: '',
  pathStyle: false,
};

export function StorageStep({
  initialize,
  mode,
  preferences,
  openEditor,
  previewSource,
  onPreviewSource,
  onBack,
  onNext,
  onRecover,
}: {
  initialize?: (preferences: SetupPreferences, addSource: boolean) => Promise<void>;
  mode: SetupMode;
  preferences: SetupPreferences;
  openEditor: boolean;
  previewSource?: StoragePreview;
  onPreviewSource: (value: StoragePreview) => void;
  onBack: () => void;
  onNext: () => void;
  onRecover?: () => void;
}) {
  const client = useQueryClient();
  const desktop = mode === 'desktop';
  const preview = mode === 'preview';
  const [dialog, setDialog] = useState<'join' | 'verify' | 'resume' | 'paired' | null>(
    desktop && '__ISLUNE_STORAGE_ADOPTION__' in window ? 'resume' : null,
  );
  const [example, setExample] = useState<StoragePreview>('empty');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const status = useQuery({
    queryKey: syncStatusKey,
    queryFn: () => call<SyncStatus>('sync_status'),
    networkMode: 'always',
    enabled: desktop,
    retry: false,
  });
  const current = desktop ? status.data : undefined;
  const config = current?.config;
  const verified = preview
    ? !!previewSource
    : !!current?.configured &&
      config?.storageSourceEnabled &&
      config.storageSourceVerification?.state === 'healthy';
  const waiting = !!busy || !!dialog || (desktop && (status.isFetching || !current));
  const name = preview ? '演示存储源' : config?.storageSourceName || config?.bucket;

  async function advance(addSource = false) {
    if (waiting) return;
    setError('');
    setBusy(addSource ? 'add' : 'next');
    try {
      if (mode === 'fresh') {
        if (initialize) await initialize(preferences, addSource);
        else await call('vault_initialize', { firstRun: preferences, addSource });
        return;
      }
      if (desktop) {
        if (current?.configured && !verified) {
          if (
            !(await confirmDialog({
              title: '仅使用本地数据库？',
              description:
                '将清除刚才未完成验证的存储源配置和凭据。以后可以在「同步与备份」中重新添加。',
              confirmLabel: '仅在本地使用',
            }))
          )
            return;
          const saved = await call<SyncStatus>('storage_source_delete');
          client.setQueryData(syncStatusKey, saved);
        }
        await settings.set('onboarding.step', 'plugins');
      }
      onNext();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <SetupPage
      step="storage"
      title="把数据存在哪里？"
      description="数据会加密保存在本机。连接存储源后，还能在多台设备间同步，或将备份保存到云端。"
      nextLabel={
        verified ? '下一步' : initialize ? '仅在本机使用' : '暂不配置存储源，仅创建本地数据库'
      }
      busy={busy === 'next'}
      disabled={waiting}
      onNext={() => void advance()}
      onBack={busy || dialog ? undefined : onBack}
      error={error}
    >
      {desktop && !current ? (
        status.isPending && (
          <p className="setup-note" role="status">
            正在读取存储源…
          </p>
        )
      ) : verified ? (
        <div className="setup-verified" role="status">
          <Check size={19} aria-hidden />
          <strong>{name || '存储源'}</strong>
          <span>已完成</span>
        </div>
      ) : (
        <>
          <StorageSourceEditor
            config={config ?? emptySource}
            configured={!!current?.configured}
            verified={false}
            busy={busy}
            verifyDisabled={waiting}
            verifyOnly
            defaultOpen={openEditor && !current?.configured}
            preview={
              preview
                ? {
                    existing: example === 'existing',
                    onChange: (v) => setExample(v ? 'existing' : 'empty'),
                  }
                : undefined
            }
            onVerify={() => setDialog('verify')}
            onSave={async (source, access, secret) => {
              if (preview) return;
              if (!config) throw new Error('未能读取存储源，请重试。');
              setBusy('verify-source');
              try {
                const saved = await configureSyncSource({ ...config, ...source }, access, secret);
                client.setQueryData(syncStatusKey, saved);
              } finally {
                setBusy('');
              }
            }}
          >
            {(open) => (
              <Button
                className="setup-source"
                variant="outline"
                aria-haspopup="dialog"
                busy={busy === 'add'}
                disabled={waiting}
                onClick={() => (mode === 'fresh' ? void advance(true) : open())}
              >
                <Cloud size={18} aria-hidden />
                {current?.configured ? '编辑并验证存储源' : '添加存储源'}
                <ChevronRight size={16} aria-hidden />
              </Button>
            )}
          </StorageSourceEditor>
          {current?.configured && (
            <Button variant="outline" disabled={waiting} onClick={() => setDialog('verify')}>
              继续验证
            </Button>
          )}
          <Button
            variant="ghost"
            className="setup-source setup-pair"
            aria-haspopup="dialog"
            disabled={waiting}
            onClick={() => setDialog('join')}
          >
            <MonitorSmartphone size={18} aria-hidden />
            已有设备在同步？从原设备快速配置
            <ChevronRight size={16} aria-hidden />
          </Button>
          {onRecover && (
            <Button
              variant="ghost"
              className="setup-recovery"
              disabled={waiting}
              onClick={onRecover}
            >
              使用根秘钥或备份恢复数据库
            </Button>
          )}
        </>
      )}
      {desktop && status.isError && (
        <div className="setup-retry" role="alert">
          {status.error.message}
          <Button onClick={() => void status.refetch()}>重试</Button>
        </div>
      )}
      {dialog === 'join' && (
        <JoinDialog
          firstRun={desktop ? undefined : preferences}
          onClose={() => setDialog(null)}
          onPreviewSync={preview ? () => setDialog('paired') : undefined}
        />
      )}
      {dialog && dialog !== 'join' && (
        <StorageVerification
          resume={dialog === 'resume'}
          preview={
            preview &&
            (dialog === 'paired' ? { clone: 'discard' } : example === 'empty' ? 'empty' : true)
          }
          cloudKeyBackupEnabled={config?.cloudKeyBackupEnabled}
          passphraseSet={current?.keyProtection?.passphraseSet}
          onVerified={() => {
            if (preview) onPreviewSource(dialog === 'paired' ? 'existing' : example);
          }}
          onClose={() => {
            if (dialog === 'resume') Reflect.deleteProperty(window, '__ISLUNE_STORAGE_ADOPTION__');
            if (desktop) void status.refetch();
            setDialog(null);
          }}
        />
      )}
    </SetupPage>
  );
}
