import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Checkbox, Dialog, DialogFooter, ProgressBar, Spinner } from '@islune/ui';
import { Check, RefreshCw } from 'lucide-react';
import { call, settings, type PluginInfo } from '../../services/core';
import { PermissionChoices } from '../../pages/plugins/PluginControls';
import { initialPluginPermissions, type PluginInspection } from '../../pages/plugins/PluginInstall';
import { usePluginInstallProtection } from '../../pages/plugins/usePluginInstallProtection';
import { pluginPlan, previewCatalog, type Catalog, type StoragePreview } from './setup';
import { SetupPage } from './SetupPage';

export function PluginStep({
  preview,
  source,
  onNext,
  onBack,
}: {
  preview: boolean;
  source?: StoragePreview;
  onNext: () => void;
  onBack: () => void;
}) {
  const protection = usePluginInstallProtection();
  const catalog = useQuery({
    queryKey: ['onboarding-catalog', preview, source],
    queryFn: async () => {
      if (preview) return { catalog: previewCatalog(source), installed: [] };
      const [catalog, installed] = await Promise.all([
        call<Catalog>('onboarding_catalog'),
        call<PluginInfo[]>('plugin_list'),
      ]);
      return { catalog, installed: installed.map((item) => item.id) };
    },
    networkMode: 'always',
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const [selection, setSelection] = useState<string[]>([]);
  const [done, setDone] = useState<string[]>([]);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [review, setReview] = useState<PluginInspection>();
  const [grants, setGrants] = useState<string[]>([]);
  const decision = useRef<((permissions?: string[]) => void) | undefined>(undefined);
  const running = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      decision.current?.();
      decision.current = undefined;
    };
  }, []);
  const loadError = catalog.error?.message || catalog.data?.catalog.error;
  const plan = catalog.data && pluginPlan(catalog.data.catalog, catalog.data.installed);
  const restoring = plan?.restoring === true;
  const items = plan?.available ?? [];
  const pending = items.filter(
    (item) => (restoring || selection.includes(item.id)) && !done.includes(item.id),
  );
  const working = !!progress;
  const loading = catalog.isFetching;
  const defer = !!loadError || (restoring && !!plan?.unavailable.length && !pending.length);
  function reviewPermissions(inspection: PluginInspection) {
    if (!inspection.manifest.permissions.length) return [];
    return new Promise<string[] | undefined>((resolve) => {
      decision.current = resolve;
      setGrants(initialPluginPermissions(inspection, []));
      setReview(inspection);
    });
  }
  function finishReview(permissions?: string[]) {
    decision.current?.(permissions);
    decision.current = undefined;
    setReview(undefined);
  }
  async function back() {
    if (running.current) return;
    running.current = true;
    try {
      if (!preview) await settings.set('onboarding.step', 'storage');
      onBack();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      running.current = false;
    }
  }
  async function advance(skip = false) {
    if (running.current || (loading && !skip)) return;
    running.current = true;
    setError('');
    let current = '';
    try {
      if (!skip) {
        for (const item of pending) {
          current = item.name;
          setProgress(item.name);
          if (preview) {
            await new Promise((resolve) => window.setTimeout(resolve, 500));
          } else {
            const packageRef = { id: item.id, sha256: item.sha256 };
            const inspected = await call<PluginInspection>('onboarding_inspect_plugin', packageRef);
            if (!mounted.current) return;
            const permissions = await reviewPermissions(inspected);
            if (!permissions || !mounted.current) return;
            const installed = await protection.run((password) =>
              call('onboarding_install_plugin', { ...packageRef, permissions, password }),
            );
            if (!installed) return;
          }
          if (!mounted.current) return;
          setDone((prev) => [...prev, item.id]);
        }
      }
      current = '';
      if (!preview) await settings.set('onboarding.step', 'complete');
      onNext();
    } catch (failure) {
      setError((current ? current + ' 安装失败。' : '') + (failure as Error).message);
    } finally {
      setProgress('');
      running.current = false;
    }
  }
  function nextLabel() {
    if (working) return '正在下载安装插件';
    if (loading) return '正在检查插件';
    if (error && pending.length) return '重试安装';
    if (restoring && pending.length) return '下载并安装';
    return defer ? '稍后安装' : '下一步';
  }

  const title = loading
    ? '检查可用插件'
    : restoring
      ? '恢复云端插件'
      : items.length
        ? '要预装哪些插件？'
        : '安装官方插件';
  const description = loading
    ? '正在核对已同步的数据和可用的官方插件。'
    : restoring
      ? '检测到云端有插件数据。安装对应的官方插件后，就能在本机打开这些内容。'
      : items.length
        ? '勾选想用的官方插件，或稍后在「插件管理」中添加。'
        : '可以先完成设置，稍后在「设置 → 插件管理」中添加。';
  return (
    <SetupPage
      step="plugins"
      title={title}
      description={description}
      nextLabel={nextLabel()}
      disabled={loading}
      onNext={() => void advance()}
      onBack={() => void back()}
      busy={working}
      error={error}
    >
      {loading ? (
        <div className="setup-loading" role="status">
          <Spinner size="sm" />
          正在获取官方插件目录…
          <Button variant="ghost" onClick={() => void advance(true)}>
            稍后安装
          </Button>
        </div>
      ) : (
        <>
          {loadError && (
            <div role="alert" className="setup-retry">
              <span>{loadError}</span>
              <Button variant="outline" onClick={() => void catalog.refetch()}>
                <RefreshCw size={14} />
                重试
              </Button>
            </div>
          )}
          {!loadError && !items.length && !restoring && <p>当前没有可预装的官方插件。</p>}
          {!loadError && !items.length && restoring && !plan?.unavailable.length && (
            <p>对应的插件已经安装。</p>
          )}
          {!!items.length && (
            <div
              className="setup-list"
              role="group"
              aria-label={restoring ? '待恢复的官方插件' : '可选官方插件'}
            >
              {items.map((item) => {
                const installed = done.includes(item.id);
                return (
                  <Checkbox
                    key={item.id}
                    aria-label={item.name}
                    checked={installed || restoring || selection.includes(item.id)}
                    disabled={installed || working || restoring}
                    onChange={(event) =>
                      setSelection(
                        event.target.checked
                          ? [...selection, item.id]
                          : selection.filter((id) => id !== item.id),
                      )
                    }
                  >
                    <span>{item.name}</span>
                    {installed && <Check size={15} aria-label="已安装" />}
                  </Checkbox>
                );
              })}
            </div>
          )}
          {!!plan?.unavailable.length && (
            <p className="setup-note">
              {loadError ? '等待安装' : '官方目录中暂无匹配版本'}（{plan.unavailable.join('、')}
              ）。同步数据会保留，稍后可在插件管理中处理。
            </p>
          )}
          {working ? (
            <div role="status" className="setup-install">
              <span>正在下载安装插件 · {progress}</span>
              <ProgressBar aria-label="插件安装进度" isIndeterminate>
                <ProgressBar.Track>
                  <ProgressBar.Fill />
                </ProgressBar.Track>
              </ProgressBar>
            </div>
          ) : (
            !!items.length && (
              <p className="setup-note">首次安装时会预选插件申请的全部权限，确认前可以取消勾选。</p>
            )
          )}
          {error && pending.length > 0 && !working && (
            <Button variant="ghost" onClick={() => void advance(true)}>
              稍后安装
            </Button>
          )}
        </>
      )}
      <Dialog
        open={!!review}
        title={'确认安装' + (review?.manifest.name ?? '')}
        onOpenChange={(open) => {
          if (!open) finishReview();
        }}
      >
        {review && (
          <PermissionChoices
            requested={review.manifest.permissions}
            selected={grants}
            onChange={setGrants}
          />
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => finishReview()}>
            取消
          </Button>
          <Button variant="outline" outlineTone="accent" onClick={() => finishReview(grants)}>
            确认安装
          </Button>
        </DialogFooter>
      </Dialog>
      {protection.prompt}
    </SetupPage>
  );
}
