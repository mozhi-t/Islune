import { useAppStore } from '../stores/app';
import { toast } from '../services/feedback';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Button,
  Checkbox,
  Dialog,
  DialogFooter,
  ProgressBar,
  useReducedUiMotion,
} from '@islune/ui';
import { flushAll } from '../services/autosave';
import { call } from '../services/core';
import { displayDesktopVersion } from '../services/desktop-version';
import { usePrivacyPasswordStatus } from '../services/privacy-password';
import { UpdateDigits } from '../components/StorageDigits';
import './software-update.css';

export interface UpdatePreferences {
  checkSource: 'github';
  downloadSource: 'github';
  channel: 'stable' | 'beta';
  autoDownload: boolean;
  installOnExit: boolean;
}

interface Changes {
  added: string[];
  fixed: string[];
  other: string[];
}

const releaseCopy = {
  'zh-CN': {
    titles: ['新增', '修复', '其他'],
    empty: '暂无',
    unavailable: '暂无简体中文更新说明。',
    releaseDate: '发布日期',
  },
  en: {
    titles: ['Added', 'Fixed', 'Other'],
    empty: 'None',
    unavailable: 'English release notes are unavailable.',
    releaseDate: 'Release date',
  },
} as const;
type ReleaseLocale = keyof typeof releaseCopy;
type LocalizedChanges = Partial<Record<ReleaseLocale, Changes>>;

interface UpdateStatus {
  currentVersion: string;
  preferences: UpdatePreferences;
  update: {
    version: string;
    beta: boolean;
    releaseDate: string | null;
    changes: LocalizedChanges;
  } | null;
  checking: boolean;
  checked: boolean;
  progress: number | null;
  ready: boolean;
  error: string | null;
  installedFrom: string | null;
}

const UpdateContext = createContext<{
  status?: UpdateStatus;
  loadError?: string;
  checking: boolean;
  saving: boolean;
  check: () => Promise<void>;
  save: (patch: Partial<UpdatePreferences>) => Promise<void>;
  show: () => void;
} | null>(null);

export function useSoftwareUpdate() {
  const context = useContext(UpdateContext);
  if (!context) throw new Error('SoftwareUpdateProvider is missing');
  return context;
}

const snoozeKey = 'islune.software-update.snooze';
const today = () => new Date().toLocaleDateString('en-CA');

function releaseLocale(): ReleaseLocale | undefined {
  const language = document.documentElement.lang.toLowerCase();
  if (language === 'en' || language.startsWith('en-')) return 'en';
  if (['zh', 'zh-cn', 'zh-sg', 'zh-hans'].includes(language) || language.startsWith('zh-hans-')) {
    return 'zh-CN';
  }
}

export function releaseDateLabel(date: string | null) {
  if (!date) return undefined;
  const locale = releaseLocale();
  return locale ? `${releaseCopy[locale].releaseDate} ${date}` : date;
}

export function ReleaseNotes({ changes }: { changes: LocalizedChanges }) {
  const locale = releaseLocale();
  if (!locale) return null;
  const notes = changes[locale];
  const copy = releaseCopy[locale];
  if (!notes)
    return (
      <p className="software-update-channel" lang={locale}>
        {copy.unavailable}
      </p>
    );
  const sections = [notes.added, notes.fixed, notes.other];
  return (
    <div className="software-update-notes" lang={locale}>
      {sections.map((items, group) => (
        <section key={copy.titles[group]} aria-label={copy.titles[group]}>
          <h4>{copy.titles[group]}</h4>
          {items.length > 0 ? (
            <ul>
              {items.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          ) : (
            <p>{copy.empty}</p>
          )}
        </section>
      ))}
    </div>
  );
}

export function UpdateProgress({ value }: { value: number }) {
  const reduced = useReducedUiMotion();
  return (
    <ProgressBar className="software-update-progress" value={value} aria-label="安装包下载进度">
      <ProgressBar.Track>
        <ProgressBar.Fill />
      </ProgressBar.Track>
      <span aria-hidden="true">{reduced ? value : <UpdateDigits value={value} />}%</span>
    </ProgressBar>
  );
}

export function SoftwareUpdateProvider({
  started,
  children,
}: {
  started: boolean;
  children: ReactNode;
}) {
  const privacy = usePrivacyPasswordStatus();
  const muted = useAppStore((s) => s.notificationsMuted);
  const allowPrompts = started && privacy.data?.locked === false;
  const [status, setStatus] = useState<UpdateStatus>();
  const [loadError, setLoadError] = useState<string>();
  const [checkPending, setCheckPending] = useState(false);
  const [dismissed, setDismissed] = useState<string>();
  const [manual, setManual] = useState(false);
  const [snooze, setSnooze] = useState(false);
  const [savedSnooze, setSavedSnooze] = useState(() => window.localStorage.getItem(snoozeKey));
  const [saving, setSaving] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string>();

  async function load() {
    if (!isTauri()) return;
    try {
      setStatus(await call<UpdateStatus>('desktop_update_status'));
      setLoadError(undefined);
    } catch (error) {
      setLoadError((error as Error).message);
    }
  }

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let received = false;
    const listener = listen<UpdateStatus>('desktop-update-status', ({ payload }) => {
      received = true;
      if (active) setStatus(payload);
    });
    void listener
      .then(() => (allowPrompts ? call<UpdateStatus>('desktop_update_status') : undefined))
      .then((initial) => {
        if (active && !received && initial) {
          setStatus(initial);
          setLoadError(undefined);
        }
      })
      .catch((error: Error) => {
        if (active) setLoadError(error.message);
      });
    return () => {
      active = false;
      void listener.then(
        (unlisten) => unlisten(),
        () => undefined,
      );
    };
  }, [allowPrompts]);

  const update = status?.update;
  const snoozeValue = update ? `${update.version}:${today()}` : '';
  const open =
    allowPrompts &&
    !!update &&
    !status?.installedFrom &&
    (manual || (!muted && savedSnooze !== snoozeValue && dismissed !== update.version));

  function dismiss() {
    if (installing || !update) return;
    if (snooze) {
      window.localStorage.setItem(snoozeKey, snoozeValue);
      setSavedSnooze(snoozeValue);
      setDismissed(undefined);
    } else {
      setDismissed(update.version);
    }
    setManual(false);
    setSnooze(false);
    setInstallError(undefined);
  }

  async function check(notify = true) {
    setCheckPending(true);
    try {
      if (!status) await load();
      const version = await call<string | null>('desktop_update_check');
      setLoadError(undefined);
      if (notify) {
        if (version) toast.success(`发现新版本 ${displayDesktopVersion(version)}`);
        else toast.info('当前已是最新版本');
      }
    } catch (error) {
      const message = (error as Error).message;
      if (!status) setLoadError(message);
      if (notify) toast.danger('检查更新失败', { description: message });
    } finally {
      setCheckPending(false);
    }
  }

  async function save(patch: Partial<UpdatePreferences>) {
    if (!status || saving) return;
    setSaving(true);
    try {
      await call('desktop_update_preferences', {
        preferences: { ...status.preferences, ...patch },
      });
      if (patch.channel || patch.autoDownload) await check(false);
    } catch (error) {
      toast.danger((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function install() {
    setInstalling(true);
    setInstallError(undefined);
    try {
      await flushAll();
      await call('desktop_update_install');
    } catch (error) {
      setInstallError((error as Error).message);
    } finally {
      setInstalling(false);
    }
  }

  async function acknowledge() {
    try {
      await call('desktop_update_acknowledge');
    } catch (error) {
      toast.danger((error as Error).message);
    }
  }

  function show() {
    setInstallError(undefined);
    setManual(true);
  }

  return (
    <UpdateContext.Provider
      value={{
        status,
        loadError,
        checking: checkPending || !!status?.checking,
        saving,
        check,
        save,
        show,
      }}
    >
      {children}
      {status && update && (
        <Dialog
          title={status.ready ? '安装包已下载' : '发现新版本'}
          open={open}
          onOpenChange={(next) => {
            if (!next) dismiss();
          }}
          dismissable={!installing}
          closeButtonVariant="outline"
          description={status.ready ? '继续后，Islune 会退出并打开安装包。' : undefined}
        >
          <div className="software-update-dialog">
            <div className="software-update-versions">
              <span>
                当前版本 <strong>{displayDesktopVersion(status.currentVersion)}</strong>
              </span>
              <span aria-hidden="true">→</span>
              <span>
                新版本 <strong>{displayDesktopVersion(update.version)}</strong>
              </span>
              {update.beta && !update.version.includes('-beta.') && (
                <span className="software-update-channel">Beta</span>
              )}
            </div>
            {update.releaseDate && (
              <time className="software-update-channel" dateTime={update.releaseDate}>
                {releaseDateLabel(update.releaseDate)}
              </time>
            )}
            <div className="software-update-dialog-notes">
              <ReleaseNotes changes={update.changes} />
            </div>
            {status.progress !== null && <UpdateProgress value={status.progress} />}
            {(installError || status.error) && (
              <p className="error-text" role="alert">
                {installError || status.error}
              </p>
            )}
            <Checkbox checked={snooze} onChange={(event) => setSnooze(event.target.checked)}>
              今日内不再提醒
            </Checkbox>
          </div>
          <DialogFooter>
            <Button onClick={dismiss} disabled={installing}>
              稍后更新
            </Button>
            {status.ready ? (
              <Button
                variant="primary"
                busy={installing}
                disabled={installing}
                onClick={() => void install()}
              >
                继续升级
              </Button>
            ) : (
              <Button
                variant="primary"
                busy={status.progress !== null}
                disabled={status.progress !== null || status.checking}
                onClick={() => void call('desktop_update_download').catch(() => undefined)}
              >
                立即更新
              </Button>
            )}
          </DialogFooter>
        </Dialog>
      )}
      <Dialog
        title="更新成功"
        open={allowPrompts && !muted && !!status?.installedFrom}
        onOpenChange={(next) => {
          if (!next) void acknowledge();
        }}
        size="compact"
      >
        <div className="software-update-versions">
          <span>
            旧版本{' '}
            <strong>{status?.installedFrom && displayDesktopVersion(status.installedFrom)}</strong>
          </span>
          <span aria-hidden="true">→</span>
          <span>
            当前版本 <strong>{status && displayDesktopVersion(status.currentVersion)}</strong>
          </span>
        </div>
        <DialogFooter>
          <Button variant="primary" onClick={() => void acknowledge()}>
            完成
          </Button>
        </DialogFooter>
      </Dialog>
    </UpdateContext.Provider>
  );
}
