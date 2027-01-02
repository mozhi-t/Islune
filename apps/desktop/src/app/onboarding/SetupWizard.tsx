import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Monitor, Moon, Sun, X } from 'lucide-react';
import { Button, SegmentedControl, Tabs, Toggle } from '@islune/ui';
import { applyUiAppearance, useThemeScheme, type ThemeMode } from '@islune/ui/appearance';
import { settings } from '../../services/core';
import {
  generalPreferencesKey,
  setGeneralPreference,
  type CloseMode,
} from '../../services/general-preferences';
import type { DesktopPreferences } from '../../shell/appearance';
import { JoinDialog } from '../../components/sync-clone/JoinDialog';
import { SetupPage } from './SetupPage';
import { StorageStep } from './StorageStep';
import { PluginStep } from './PluginStep';
import {
  defaults,
  resumeStep,
  type SetupMode,
  type SetupPreferences,
  type StoragePreview,
} from './setup';
import '@islune/ui/recipes/onboarding.css';

interface Props {
  mobile?: {
    notificationControl: ReactNode;
    notificationArtwork: ReactNode;
    initialize: (value: SetupPreferences, addSource: boolean) => Promise<void>;
  };
  mode: SetupMode;
  entry?: string | null;
  initial?: SetupPreferences;
  chrome?: ReactNode;
  onEnter?: () => void;
  onExit?: () => void;
  onRecover?: () => void;
  invitation?: string | null;
  onDismissInvitation?: () => void;
}

// Keep the Chinese reading order stable while the visual greeting alternates.
function WelcomeLine({ zh, en }: { zh: string; en: string }) {
  return (
    <>
      <span lang="zh-CN">{zh}</span>
      <span lang="en" aria-hidden>
        {en}
      </span>
    </>
  );
}

export default function SetupWizard({
  mode,
  mobile,
  entry = null,
  initial = defaults,
  chrome,
  onEnter,
  onExit,
  onRecover,
  invitation,
  onDismissInvitation,
}: Props) {
  const client = useQueryClient();
  const adopting = mode === 'desktop' && '__ISLUNE_STORAGE_ADOPTION__' in window;
  const [step, setStep] = useState(() => resumeStep(entry, adopting));
  const [openEditor, setOpenEditor] = useState(entry === 'add' && !adopting);
  const [preferences, setPreferences] = useState(initial);
  const [previewSource, setPreviewSource] = useState<StoragePreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const preview = mode === 'preview';
  const scheme = useThemeScheme(preferences.theme);
  const preferenceKey = mobile ? 'ui.mobilePreferences' : 'ui.preferences';
  const queryKey = mobile ? [preferenceKey] : ['preferences'];
  const original = useRef(client.getQueryData<DesktopPreferences>(queryKey));

  useLayoutEffect(() => {
    const root = document.documentElement;
    const wasReduced = root.classList.contains('reduce-motion');
    const wasContrast = root.classList.contains('high-contrast');
    const theme = root.dataset.theme === 'dark' ? 'dark' : 'light';
    return () => {
      root.classList.toggle('reduce-motion', wasReduced);
      root.classList.toggle('high-contrast', wasContrast);
      if (preview) applyUiAppearance(theme, original.current?.accentColor);
    };
  }, [preview]);
  useLayoutEffect(() => {
    if (mobile) document.documentElement.dataset.themeMode = preferences.theme;
    applyUiAppearance(scheme, original.current?.accentColor);
    document.documentElement.classList.toggle(
      'reduce-motion',
      preferences.reduceMotion || (preview && !!original.current?.reduceMotion),
    );
    if (mobile)
      document.documentElement.classList.toggle('high-contrast', !!preferences.highContrast);
  }, [
    scheme,
    preferences.theme,
    preferences.reduceMotion,
    preferences.highContrast,
    preview,
    !!mobile,
  ]);

  async function submit(enter = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (mode === 'desktop') {
        if (enter) {
          await settings.set('onboarding.completed', true);
        } else {
          const current = client.getQueryData<DesktopPreferences>(queryKey);
          const next = {
            ...current,
            theme: preferences.theme,
            reduceMotion: preferences.reduceMotion,
          };
          const updated = mobile ? { ...next, highContrast: !!preferences.highContrast } : next;
          await settings.set(preferenceKey, updated);
          client.setQueryData(queryKey, updated);
          if (!mobile) {
            const general = await setGeneralPreference({
              key: 'closeMode',
              value: preferences.closeMode,
            });
            client.setQueryData(generalPreferencesKey, general);
          }
          await settings.set('onboarding.step', 'storage');
        }
      }
      if (enter) onEnter?.();
      else setStep('storage');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="setup-shell">
      {chrome}
      <main
        aria-label={preview ? '初始化引导预演' : '首次设置'}
        className="setup"
        data-tauri-drag-region={preview ? 'deep' : undefined}
        data-welcome={step === 'welcome' || undefined}
      >
        {onExit && (
          <Button variant="ghost" className="setup-exit" onClick={onExit}>
            <X size={14} aria-hidden />
            退出预演
          </Button>
        )}
        {step === 'welcome' && (
          <SetupPage
            step={step}
            title={<WelcomeLine zh="你好" en="Hello" />}
            description={<WelcomeLine zh="欢迎使用 Islune" en="Welcome to Islune" />}
            onNext={() => setStep('language')}
          />
        )}
        {step === 'language' && (
          <SetupPage
            step={step}
            title="选择语言"
            description="选择你在 Islune 中使用的界面语言。"
            onBack={() => setStep('welcome')}
            onNext={() => setStep('appearance')}
          >
            <Tabs className="islune-tabs" selectedKey="zh-CN">
              <Tabs.ListContainer>
                <Tabs.List aria-label="界面语言">
                  <Tabs.Tab id="zh-CN">
                    简体中文 <Check size={15} aria-hidden />
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id="en" isDisabled>
                    English <small>即将推出</small>
                    <Tabs.Indicator />
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>
          </SetupPage>
        )}
        {step === 'appearance' && (
          <SetupPage
            step={step}
            title="选择外观"
            description="跟随系统时，Islune 会随设备切换浅色和深色。"
            onBack={() => setStep('language')}
            onNext={() => setStep('general')}
          >
            <SegmentedControl
              label="界面外观"
              value={preferences.theme}
              options={[
                { value: 'system', label: '跟随系统', icon: <Monitor size={16} /> },
                { value: 'light', label: '浅色', icon: <Sun size={16} /> },
                { value: 'dark', label: '深色', icon: <Moon size={16} /> },
              ]}
              onValueChange={(theme) =>
                setPreferences({ ...preferences, theme: theme as ThemeMode })
              }
            />
            <div className="setup-toggle">
              <span>减少动态效果</span>
              <Toggle
                aria-label="减少动态效果"
                checked={preferences.reduceMotion}
                onChange={(reduceMotion) => setPreferences({ ...preferences, reduceMotion })}
              />
            </div>
            {mobile && (
              <div className="setup-toggle">
                <span>增强对比度</span>
                <Toggle
                  aria-label="增强对比度"
                  checked={!!preferences.highContrast}
                  onChange={(highContrast) => setPreferences({ ...preferences, highContrast })}
                />
              </div>
            )}
          </SetupPage>
        )}
        {step === 'general' && mobile && (
          <SetupPage
            step={step}
            title="接收提醒"
            artwork={mobile.notificationArtwork}
            description="允许系统通知后，任务到期和订阅续费时可以在通知栏看到提醒。稍后也能在设置中开启。"
            onBack={() => setStep('appearance')}
            onNext={() => void submit()}
            busy={busy}
            error={error}
          >
            {mobile.notificationControl}
          </SetupPage>
        )}
        {step === 'general' && !mobile && (
          <SetupPage
            step={step}
            title="关闭窗口时"
            description="隐藏到托盘后，Islune 会在后台继续同步并接收提醒。直接退出会停止后台运行。"
            busy={busy}
            error={error}
            onBack={() => setStep('appearance')}
            onNext={() => void submit()}
          >
            <SegmentedControl
              label="关闭窗口时"
              value={preferences.closeMode}
              options={[
                { value: 'ask', label: '每次询问' },
                { value: 'tray', label: '隐藏到托盘' },
                { value: 'exit', label: '直接退出' },
              ]}
              onValueChange={(closeMode) =>
                setPreferences({ ...preferences, closeMode: closeMode as CloseMode })
              }
            />
          </SetupPage>
        )}
        {step === 'storage' && (
          <StorageStep
            initialize={mobile?.initialize}
            mode={mode}
            preferences={preferences}
            openEditor={openEditor}
            previewSource={previewSource}
            onPreviewSource={setPreviewSource}
            onBack={() => {
              setOpenEditor(false);
              setStep('general');
            }}
            onNext={() => {
              setOpenEditor(false);
              setStep('plugins');
            }}
            onRecover={onRecover}
          />
        )}
        {step === 'plugins' && (
          <PluginStep
            preview={preview}
            source={previewSource}
            onBack={() => setStep('storage')}
            onNext={() => setStep('complete')}
          />
        )}
        {step === 'complete' && (
          <SetupPage
            step={step}
            title="一切准备就绪"
            description="初始化已完成。进入 Islune，跟随新手教程熟悉主页和常用工具。"
            busy={busy}
            error={error}
            nextLabel="进入 Islune"
            onNext={() => void submit(true)}
          />
        )}
      </main>
      {invitation && onDismissInvitation && (
        <JoinDialog initialLink={invitation} firstRun={preferences} onClose={onDismissInvitation} />
      )}
    </div>
  );
}
