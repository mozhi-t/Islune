import { getVersion } from '@tauri-apps/api/app';
import { isTauri } from '@tauri-apps/api/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, SettingGroup, SettingRow, Toggle, toast } from '@islune/ui';
import { Copy } from 'lucide-react';
import { settings } from '../../services/core';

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
  const savePreview = useMutation({
    mutationFn: (enabled: boolean) => settings.set(previewKey, enabled),
    onSuccess: (_, enabled) => client.setQueryData([previewKey], enabled),
    onError: (error) => void toast.danger(error.message),
  });

  async function copyEnvironment() {
    try {
      const shell = desktop ? `Islune ${await getVersion()} · Tauri` : 'Islune · 浏览器预览';
      await navigator.clipboard.writeText(`${shell}\n${navigator.userAgent}`);
      toast.success('已复制运行环境');
    } catch {
      toast.danger('无法复制运行环境');
    }
  }

  return (
    <>
      <SettingGroup title="界面测试">
        <SettingRow
          id="setting-preview-transitions"
          title="仅预演设置动效"
          description="用于测试设置操作的页面过渡、进度显示和完成反馈。开启后会模拟操作流程，跳过实际执行步骤。"
        >
          <Toggle
            checked={preference.data === true}
            disabled={
              !desktop || preference.isPending || preference.isError || savePreview.isPending
            }
            onChange={(enabled) => savePreview.mutate(enabled)}
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="运行诊断">
        <SettingRow
          id="setting-copy-runtime"
          title="运行环境"
          description="复制应用版本和 WebView 环境，便于记录测试结果。"
        >
          <Button onClick={() => void copyEnvironment()}>
            <Copy size={14} aria-hidden="true" /> 复制信息
          </Button>
        </SettingRow>
      </SettingGroup>
    </>
  );
}
