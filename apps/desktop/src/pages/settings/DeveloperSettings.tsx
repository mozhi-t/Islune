import { toast } from '../../services/feedback';
import { PLUGIN_SYSTEM } from '@islune/plugin-protocol/system';
import { settingCopy } from './setting-copy';
import { lazy, Suspense, useCallback, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { isTauri } from '@tauri-apps/api/core';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Dialog,
  DialogFooter,
  Field,
  Input,
  Select,
  SettingGroup,
  SettingRow,
  Toggle,
} from '@islune/ui';
import { Copy } from 'lucide-react';
import { QueryError } from '../../components/QueryState';
import { SyncClone } from '../../components/sync-clone/SyncClone';
import { settings } from '../../services/core';
import { displayDesktopVersion } from '../../services/desktop-version';
import { StartupPreview } from '../../app/StartupGate';
import { useAppStore } from '../../stores/app';
import { StorageVerification } from './StorageVerification';
import { CatalogPluginUpdatePreview, type PreviewOutcome } from '../plugins/CatalogPluginUpdates';

const SetupPreview = lazy(() => import('../../app/onboarding/SetupPreview'));
const keys = {
  enabled: 'ui.developerMode',
  preview: 'ui.developer.previewTransitions',
};
const developerOptions = queryOptions({
  queryKey: ['developer-options'],
  queryFn: async () => {
    const [enabled, preview] = await Promise.all([
      settings.get<boolean>(keys.enabled),
      settings.get<boolean>(keys.preview),
    ]);
    return { enabled: enabled === true, preview: preview === true };
  },
});

export function useDeveloperOptions() {
  return useQuery({
    ...developerOptions,
    select: ({ enabled, preview }) => ({ enabled, preview: enabled && preview }),
    enabled: isTauri(),
  });
}

export function DeveloperSettings() {
  const desktop = isTauri();
  const client = useQueryClient();
  const preference = useDeveloperOptions();
  const [startupPreview, setStartupPreview] = useState(false);
  const [setupPreview, setSetupPreview] = useState(false);
  const closeSetupPreview = useCallback(() => setSetupPreview(false), []);
  const closeStartupPreview = useCallback(() => setStartupPreview(false), []);
  const [verificationOpen, setVerificationOpen] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [pluginPreview, setPluginPreview] = useState<PreviewOutcome>();
  const save = useMutation({
    mutationFn: ({ key, value }: { key: keyof typeof keys; value: boolean }) =>
      settings.set(keys[key], value),
    onMutate: () => client.cancelQueries(developerOptions),
    onSuccess: (_, { key, value }) =>
      client.setQueryData(developerOptions.queryKey, (current) =>
        current ? { ...current, [key]: value } : current,
      ),
    onError: (error) => void toast.danger(error.message),
  });
  const enabled = preference.isSuccess && preference.data.enabled;
  const disabled = !enabled || save.isPending;
  const preview = enabled && preference.data.preview;
  const previewDisabled = disabled || !preview;

  async function copyEnvironment() {
    try {
      const shell = desktop
        ? `Islune ${displayDesktopVersion(await getVersion())} · Tauri`
        : 'Islune · 浏览器预览';
      await navigator.clipboard.writeText(`${shell}\n${navigator.userAgent}`);
      toast.success('已复制运行环境');
    } catch {
      toast.danger('无法复制运行环境');
    }
  }

  return (
    <>
      <QueryError retryVariant="outline" error={preference.error} retry={preference.refetch} />
      <SettingGroup title="常规">
        <SettingRow id="setting-developer-mode" {...settingCopy.developerMode}>
          <Toggle
            checked={enabled}
            disabled={!desktop || !preference.isSuccess || save.isPending}
            onChange={(value) => save.mutate({ key: 'enabled', value })}
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="界面测试">
        <NotificationTest disabled={disabled} />
        <SettingRow
          id="setting-preview-transitions"
          title="仅预演设置动效"
          description="模拟设置操作的页面过渡、进度和完成反馈。开启后，隐私密码罚时缩短为 5 秒。"
        >
          <Toggle
            checked={preview}
            disabled={disabled}
            onChange={(value) => save.mutate({ key: 'preview', value })}
          />
        </SettingRow>
        <SettingRow
          id="setting-preview-onboarding"
          title="初始化引导与新手教程"
          description="用演示数据体验首次设置、存储源验证和插件安装。预演不会修改配置。"
        >
          <Button variant="outline" disabled={disabled} onClick={() => setSetupPreview(true)}>
            预演引导
          </Button>
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() => useAppStore.setState({ tour: 'preview' })}
          >
            预演教程
          </Button>
        </SettingRow>
        <SettingRow
          id="setting-preview-startup"
          title="开屏动画"
          description="在当前窗口预演外观设置中选定的开屏动画。"
        >
          <Button
            variant="outline"
            disabled={previewDisabled}
            onClick={() => setStartupPreview(true)}
          >
            预演开屏
          </Button>
        </SettingRow>
        <SettingRow
          id="setting-preview-plugin-updates"
          title="预演插件更新"
          description="使用演示数据查看下载、安装、重试和重启提示。"
        >
          <Button
            variant="outline"
            disabled={previewDisabled}
            onClick={() => setPluginPreview('success')}
          >
            成功
          </Button>
          <Button
            variant="outline"
            disabled={previewDisabled}
            onClick={() => setPluginPreview('partial')}
          >
            部分失败
          </Button>
          <Button
            variant="outline"
            disabled={previewDisabled}
            onClick={() => setPluginPreview('failure')}
          >
            全部失败
          </Button>
        </SettingRow>
        <SettingRow
          id="setting-preview-sync-clone"
          title="预演克隆同步配置"
          description="用预设链接和核对码体验两台设备的配对与首次同步。无需配置存储源。"
        >
          <Button variant="outline" disabled={disabled} onClick={() => setCloneOpen(true)}>
            预演克隆
          </Button>
        </SettingRow>
        <SettingRow
          id="setting-preview-storage-verification"
          title="存储源验证"
          description={
            preview
              ? '用演示数据查看连接检查、根秘钥验证与更换、首次同步流程。'
              : '开启「仅预演设置动效」后可体验模拟验证。'
          }
        >
          <Button
            variant="outline"
            disabled={previewDisabled}
            onClick={() => setVerificationOpen(true)}
          >
            预演验证
          </Button>
        </SettingRow>
      </SettingGroup>
      {startupPreview && <StartupPreview onClose={closeStartupPreview} />}
      {setupPreview && (
        <Suspense>
          <SetupPreview onClose={closeSetupPreview} />
        </Suspense>
      )}
      {cloneOpen && <SyncClone mode="preview" onClose={() => setCloneOpen(false)} />}
      {verificationOpen && (
        <StorageVerification preview onClose={() => setVerificationOpen(false)} />
      )}
      {pluginPreview && (
        <CatalogPluginUpdatePreview
          outcome={pluginPreview}
          close={() => setPluginPreview(undefined)}
        />
      )}
      <SettingGroup title="运行诊断">
        <SettingRow
          id="setting-copy-runtime"
          title="运行环境"
          description="复制应用版本和 WebView 环境，便于记录测试结果。"
        >
          <Button variant="outline" disabled={disabled} onClick={() => void copyEnvironment()}>
            <Copy size={14} aria-hidden="true" /> 复制信息
          </Button>
        </SettingRow>
        <SettingRow id="setting-plugin-system" title="插件系统">
          <span>
            {PLUGIN_SYSTEM.name} {PLUGIN_SYSTEM.version}
          </span>
        </SettingRow>
      </SettingGroup>
    </>
  );
}

function NotificationTest({ disabled }: { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [temporary, setTemporary] = useState(true);
  const [title, setTitle] = useState('通知测试');
  const [body, setBody] = useState('这是一条来自 Islune 的测试通知。');
  const [delay, setDelay] = useState('0');
  const [deadline, setDeadline] = useState(0);
  const valid =
    title.trim() &&
    body.trim() &&
    delay !== '' &&
    Number.isInteger(+delay) &&
    +delay >= 0 &&
    +delay <= 86400;
  return (
    <>
      <SettingRow
        id="setting-notification-test"
        title="通知测试"
        description={
          deadline > Date.now()
            ? '已安排在 ' + new Date(deadline).toLocaleTimeString() + ' 发送，退出软件后取消。'
            : '可延迟发送，测试前台、后台、托盘和勿扰模式。'
        }
      >
        <Button variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
          测试通知
        </Button>
      </SettingRow>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="通知测试"
        size="compact"
        description="遵循当前勿扰设置。长期通知在本机保留 15 天。"
      >
        <form
          className="notification-test-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid) return;
            setOpen(false);
            setDeadline(Date.now() + Number(delay) * 1000);
            toast.info(title.trim(), {
              description: body.trim(),
              temporary,
              delay: Number(delay),
              onClose: () => setDeadline(0),
            });
          }}
        >
          <Field label="通知类型">
            <Select
              aria-label="通知类型"
              value={temporary ? 'temporary' : 'history'}
              onChange={(e) => setTemporary(e.target.value === 'temporary')}
            >
              <option value="temporary">临时通知</option>
              <option value="history">长期通知</option>
            </Select>
          </Field>
          <Field label="标题">
            <Input
              aria-label="标题"
              value={title}
              maxLength={160}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          <Field label="内容">
            <Input
              aria-label="内容"
              value={body}
              maxLength={2000}
              onChange={(e) => setBody(e.target.value)}
            />
          </Field>
          <Field label="延迟（秒）">
            <Input
              aria-label="延迟（秒）"
              type="number"
              min={0}
              max={86400}
              step={1}
              value={delay}
              onChange={(e) => setDelay(e.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button type="button" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button type="submit" variant="primary" disabled={!valid}>
              {+delay > 0 ? '延迟发送' : '立即发送'}
            </Button>
          </DialogFooter>
        </form>
      </Dialog>
    </>
  );
}
