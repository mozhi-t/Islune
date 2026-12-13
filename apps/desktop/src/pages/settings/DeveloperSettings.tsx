import { toast } from '../../services/feedback';
import { useCallback, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { isTauri } from '@tauri-apps/api/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { settings } from '../../services/core';
import { displayDesktopVersion } from '../../services/desktop-version';
import { StartupPreview } from '../../app/StartupGate';
import { StorageVerification } from './StorageVerification';
import { OfficialPluginUpdatePreview, type PreviewOutcome } from '../plugins/OfficialPluginUpdates';

const previewKey = 'ui.developer.previewTransitions';

export function useDeveloperPreview() {
  return useQuery({
    queryKey: [previewKey],
    queryFn: () => settings.get<boolean>(previewKey),
    enabled: isTauri(),
  });
}

export function DeveloperSettings() {
  const desktop = isTauri();
  const client = useQueryClient();
  const preference = useDeveloperPreview();
  const [startupPreview, setStartupPreview] = useState(false);
  const closeStartupPreview = useCallback(() => setStartupPreview(false), []);
  const [verificationOpen, setVerificationOpen] = useState(false);
  const [pluginPreview, setPluginPreview] = useState<PreviewOutcome>();
  const savePreview = useMutation({
    mutationFn: (enabled: boolean) => settings.set(previewKey, enabled),
    onSuccess: (_, enabled) => client.setQueryData([previewKey], enabled),
    onError: (error) => void toast.danger(error.message),
  });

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
      <SettingGroup title="界面测试">
        <NotificationTest />
        <SettingRow
          id="setting-preview-transitions"
          title="仅预演设置动效"
          description="模拟设置操作的页面过渡、进度和完成反馈。开启后，隐私密码罚时缩短为 5 秒。"
        >
          <Toggle
            checked={preference.data === true}
            disabled={
              !desktop || preference.isPending || preference.isError || savePreview.isPending
            }
            onChange={(enabled) => savePreview.mutate(enabled)}
          />
        </SettingRow>
        <SettingRow
          id="setting-preview-startup"
          title="开屏动画"
          description="在当前窗口预演外观设置中选定的开屏动画。"
        >
          <Button
            variant="outline"
            disabled={preference.data !== true || savePreview.isPending}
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
            disabled={preference.data !== true}
            onClick={() => setPluginPreview('success')}
          >
            成功
          </Button>
          <Button
            variant="outline"
            disabled={preference.data !== true}
            onClick={() => setPluginPreview('partial')}
          >
            部分失败
          </Button>
          <Button
            variant="outline"
            disabled={preference.data !== true}
            onClick={() => setPluginPreview('failure')}
          >
            全部失败
          </Button>
        </SettingRow>
        <SettingRow
          id="setting-preview-storage-verification"
          title="存储源验证"
          description={
            preference.data === true
              ? '用演示数据查看连接检查、恢复密钥、换钥与首次同步流程。'
              : '开启「仅预演设置动效」后可体验模拟验证。'
          }
        >
          <Button
            variant="outline"
            disabled={preference.data !== true || savePreview.isPending}
            onClick={() => setVerificationOpen(true)}
          >
            预演验证
          </Button>
        </SettingRow>
      </SettingGroup>
      {startupPreview && <StartupPreview onClose={closeStartupPreview} />}
      {verificationOpen && (
        <StorageVerification preview onClose={() => setVerificationOpen(false)} />
      )}
      {pluginPreview && (
        <OfficialPluginUpdatePreview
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
          <Button variant="outline" onClick={() => void copyEnvironment()}>
            <Copy size={14} aria-hidden="true" /> 复制信息
          </Button>
        </SettingRow>
      </SettingGroup>
    </>
  );
}

function NotificationTest() {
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
        <Button variant="outline" disabled={!isTauri()} onClick={() => setOpen(true)}>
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
