import { useEffect, useRef, useState } from 'react';
import { Channel } from '@tauri-apps/api/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, SettingGroup, SettingRow, Switch } from '@islune/ui';
import { displayDesktopVersion } from '../../desktop/src/services/desktop-version';
import type { ReleaseNotes } from '../../desktop/src/shell/SoftwareUpdate';
import {
  AvailableUpdate,
  UpdateSourceSettings,
  VersionSettings,
} from '../../desktop/src/pages/settings/UpdateControls';
import { call, getSetting, HostError, localId, setSetting, type Notify } from './api';

type Preferences = { includeBeta: boolean; onStart: boolean };
type Offer = {
  id: string;
  version: string;
  beta: boolean;
  releaseDate: string | null;
  changes: Parameters<typeof ReleaseNotes>[0]['changes'];
  size: number;
  name: string;
  ready?: boolean;
};

const key = 'ui.mobileUpdates';
const defaults: Preferences = { includeBeta: false, onStart: true };
function usePreferences() {
  return useQuery({
    queryKey: [key],
    queryFn: async () => {
      const value = await getSetting<Partial<Preferences>>(key);
      return {
        includeBeta: value?.includeBeta === true,
        onStart: value?.onStart ?? defaults.onStart,
      };
    },
    staleTime: Infinity,
  });
}

const check = (includeBeta: boolean) => ({
  queryKey: ['mobile-update-check', includeBeta],
  queryFn: () => call<Offer | null>('mobile_update_check', { includeBeta }),
  staleTime: Infinity,
  gcTime: Infinity,
  retry: false,
});

export function useStartupUpdateCheck(started: boolean, notify: Notify) {
  const client = useQueryClient();
  const ran = useRef(false);
  const preferences = usePreferences();
  useEffect(() => {
    if (!started || !preferences.data || ran.current) return;
    ran.current = true;
    if (preferences.data.onStart) {
      void client
        .fetchQuery(check(preferences.data.includeBeta))
        .then((update) => {
          if (update)
            notify(
              '发现 Android 新版本 ' +
                displayDesktopVersion(update.version) +
                '，可在「设置 → 软件更新」查看。',
            );
        })
        .catch(() => {});
    }
  }, [client, started, preferences.data, notify]);
}

export function useMobileAppInfo() {
  return useQuery({
    queryKey: ['mobile-app-info'],
    queryFn: () => call<{ versionName: string; separateInstall: boolean }>('mobile_app_info'),
    select: ({ versionName, separateInstall }) => ({
      version: displayDesktopVersion(versionName),
      separateInstall,
    }),
    staleTime: Infinity,
  });
}

export function MobileUpdates({ notify }: { notify: Notify }) {
  const client = useQueryClient();
  const app = useMobileAppInfo();
  const preferences = usePreferences();
  const options = preferences.data ?? defaults;
  const query = check(options.includeBeta);
  const result = useQuery({ ...query, enabled: false });
  const update = result.isFetching || (result.isError && !result.data?.ready) ? null : result.data;
  const [progress, setProgress] = useState(0);
  const request = useRef<string | null>(null);
  const save = useMutation({
    mutationFn: (next: Preferences) => setSetting(key, next),
    onSuccess: (_, next) => {
      if (next.includeBeta !== options.includeBeta)
        client.removeQueries({ queryKey: ['mobile-update-check'] });
      client.setQueryData([key], next);
    },
    onError: (error) => notify(error.message, 'error'),
  });
  const transfer = useMutation({
    mutationFn: async (offer: Offer) => {
      if (offer.ready) {
        const saved = await call<boolean>('mobile_update_export', { id: offer.id });
        if (saved) {
          client.setQueryData(query.queryKey, { ...offer, ready: false });
          notify('已保存安装包，请在系统文件管理器中打开。');
        }
        return;
      }
      const id = localId();
      request.current = id;
      setProgress(0);
      const channel = new Channel<number>();
      channel.onmessage = (value) => {
        if (request.current === id) setProgress(value);
      };
      try {
        const ready = await call<boolean>('mobile_update_download', {
          id: offer.id,
          request: id,
          progress: channel,
        });
        if (ready) client.setQueryData(query.queryKey, { ...offer, ready: true });
      } finally {
        request.current = null;
      }
    },
    onError: (error, offer) => {
      if (error instanceof HostError && error.code === 'MOBILE_UPDATE_CACHE')
        client.setQueryData(query.queryKey, { ...offer, ready: false });
    },
  });
  const cancel = () =>
    request.current ? call('mobile_update_cancel', { request: request.current }) : undefined;
  useEffect(
    () => () => {
      if (request.current)
        void call('mobile_update_cancel', { request: request.current }).catch(() => {});
    },
    [],
  );
  const busy = save.isPending || result.isFetching || transfer.isPending;
  const message =
    result.error?.message ??
    (result.isSuccess && !result.data && !result.isFetching
      ? '当前通道没有适用于此设备的新版本。'
      : undefined);

  return (
    <>
      <VersionSettings
        mobile
        version={app.data?.version}
        description={
          <>
            {message ? <span role="status">{message}</span> : '从 GitHub 检查 Android 安装包'}
            {app.data?.separateInstall && (
              <>
                <br />
                发布版会单独安装，无法覆盖此版本。
              </>
            )}
          </>
        }
        checking={result.isFetching}
        disabled={busy || !preferences.isSuccess}
        check={() => void result.refetch()}
      />
      <SettingGroup title="更新偏好">
        <UpdateSourceSettings
          mobile
          disabled={busy || !preferences.isSuccess}
          channel={options.includeBeta ? 'beta' : 'stable'}
          changeChannel={(channel) => save.mutate({ ...options, includeBeta: channel === 'beta' })}
        />
        <SettingRow
          id="setting-update-startup"
          title="启动时检查更新"
          description="发现新版本时提醒，下载前由你确认。"
        >
          <Switch
            aria-label="启动时检查更新"
            checked={options.onStart}
            disabled={busy || !preferences.isSuccess}
            onChange={(event) => save.mutate({ ...options, onStart: event.target.checked })}
          />
        </SettingRow>
        {preferences.isError && <p role="alert">{preferences.error.message}</p>}
      </SettingGroup>
      {update && (
        <AvailableUpdate
          version={displayDesktopVersion(update.version)}
          update={update}
          progress={transfer.isPending && !update.ready ? progress : null}
          action={
            transfer.isPending && !update.ready ? (
              <Button
                onClick={() =>
                  void cancel()?.catch((error: Error) => notify(error.message, 'error'))
                }
              >
                取消下载
              </Button>
            ) : (
              <Button
                variant="primary"
                busy={transfer.isPending}
                disabled={busy}
                onClick={() => transfer.mutate(update)}
              >
                {update.ready ? '保存安装包' : '下载安装包'}
              </Button>
            )
          }
        >
          <section className="mobile-release" aria-label="可用更新">
            <p>
              {update.name} · {(update.size / 1024 / 1024).toFixed(1)} MiB
            </p>
            {transfer.isError && transfer.variables.id === update.id && (
              <div className="mobile-error" role="alert">
                {transfer.error.message}
              </div>
            )}
            {update.ready && (
              <p role="status">安装包已通过签名校验。保存后可在系统文件管理器中打开。</p>
            )}
          </section>
        </AvailableUpdate>
      )}
    </>
  );
}
