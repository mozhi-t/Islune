import { AccentChoice, Select, SettingGroup, SettingRow, ThemeChoices, Toggle } from '@islune/ui';
import type { ReactNode } from 'react';
import { startupAnimation, type DesktopPreferences } from '../../shell/appearance';

export function AppearanceSettings({
  value,
  ready,
  onChange,
  children,
  mobile = false,
}: {
  value?: DesktopPreferences | null;
  ready: boolean;
  onChange: (patch: Partial<DesktopPreferences>) => Promise<void>;
  children?: ReactNode;
  mobile?: boolean;
}) {
  return (
    <>
      <SettingGroup id="setting-theme" title="界面主题">
        <ThemeChoices
          value={value?.theme}
          disabled={!ready}
          onChange={(theme) => void onChange({ theme })}
        />
        <SettingRow id="setting-accent-color" title="主题色">
          <AccentChoice
            value={value?.accentColor}
            disabled={!ready}
            onChange={(accentColor) => void onChange({ accentColor })}
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="界面与材质">
        <SettingRow
          id="setting-startup-animation"
          title="开屏动画样式"
          description="选择加载完成后进入首屏的动效"
        >
          <Select
            className="general-setting-select"
            aria-label="开屏动画样式"
            value={startupAnimation(value)}
            disabled={!ready}
            onChange={({ target }) =>
              void onChange({
                startupAnimation: target.value === 'particles' ? 'particles' : 'vivid',
              })
            }
          >
            <option value="vivid">绚丽</option>
            <option value="particles">粒子</option>
          </Select>
        </SettingRow>
        {children}
      </SettingGroup>
      <SettingGroup title="辅助功能">
        <SettingRow
          id="setting-reduce-motion"
          title="减少动态效果"
          description="关闭复杂动画，保留即时操作反馈"
        >
          <Toggle
            disabled={mobile && !ready}
            checked={!!value?.reduceMotion}
            onChange={(v) => onChange({ reduceMotion: v })}
          />
        </SettingRow>
        <SettingRow
          id="setting-reduce-transparency"
          title="减少透明效果"
          description={mobile ? '为底栏和菜单使用实色背景' : '为窗口框架使用实色背景'}
        >
          <Toggle
            disabled={mobile && !ready}
            checked={!!value?.reduceTransparency}
            onChange={(v) => onChange({ reduceTransparency: v })}
          />
        </SettingRow>
        <SettingRow
          id="setting-high-contrast"
          title="高对比度"
          description="增强边界与辅助文字的可读性"
        >
          <Toggle
            disabled={mobile && !ready}
            checked={!!value?.highContrast}
            onChange={(v) => onChange({ highContrast: v })}
          />
        </SettingRow>
      </SettingGroup>
    </>
  );
}
