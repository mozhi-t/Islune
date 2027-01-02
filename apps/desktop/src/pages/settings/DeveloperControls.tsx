import { PLUGIN_SYSTEM } from '@islune/plugin-protocol/system';
import { Button, SettingGroup, SettingRow, Toggle } from '@islune/ui';
import { ChevronRight, Copy } from 'lucide-react';
import { useCallback, useState } from 'react';
import { StartupPreview } from '../../app/StartupGate';
import { toast } from '../../services/feedback';
import { settingCopy } from './setting-copy';

export function DeveloperEntry({ open }: { open: () => void }) {
  return (
    <SettingGroup title="高级">
      <SettingRow id="setting-developer-options" {...settingCopy.developerOptions}>
        <Button variant="outline" aria-label="进入开发者选项" onClick={open}>
          进入 <ChevronRight size={14} aria-hidden="true" />
        </Button>
      </SettingRow>
    </SettingGroup>
  );
}

export function DeveloperModeSetting({
  mobile,
  enabled,
  disabled,
  onChange,
}: {
  mobile?: boolean;
  enabled: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <SettingGroup title="常规">
      <SettingRow
        id={mobile ? 'setting-developer' : 'setting-developer-mode'}
        {...settingCopy.developerMode}
      >
        <Toggle checked={enabled} disabled={disabled} onChange={onChange} />
      </SettingRow>
    </SettingGroup>
  );
}

export function StartupPreviewSetting({
  mobile = false,
  disabled,
}: {
  mobile?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <SettingRow
      id={mobile ? 'setting-startup-preview' : 'setting-preview-startup'}
      {...settingCopy.startupPreview}
    >
      <Button variant="outline" disabled={disabled} onClick={() => setOpen(true)}>
        预演开屏
      </Button>
      {open && <StartupPreview mobile={mobile} onClose={close} />}
    </SettingRow>
  );
}

export function RuntimeSettings({
  mobile,
  environment,
  disabled,
}: {
  mobile?: boolean;
  environment: () => Promise<string> | string;
  disabled: boolean;
}) {
  async function copyEnvironment() {
    try {
      const shell = await environment();
      await navigator.clipboard.writeText(shell + '\n' + navigator.userAgent);
      toast.success('已复制运行环境');
    } catch {
      toast.danger('无法复制运行环境');
    }
  }
  return (
    <SettingGroup title="运行诊断">
      <SettingRow
        id={mobile ? 'setting-runtime' : 'setting-copy-runtime'}
        title="运行环境"
        description={
          mobile
            ? '复制应用版本和 Android WebView 环境，便于排查问题。'
            : '复制应用版本和 WebView 环境，便于记录测试结果。'
        }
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
      {mobile && (
        <SettingRow title="本地存储">
          <span>SQLCipher</span>
        </SettingRow>
      )}
    </SettingGroup>
  );
}
