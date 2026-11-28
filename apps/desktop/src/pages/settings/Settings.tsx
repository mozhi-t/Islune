import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { open, save } from '@tauri-apps/plugin-dialog';
import { ArrowDown, ArrowUp, ChevronRight, Download, FolderOpen, Upload } from 'lucide-react';
import {
  AccentChoice,
  AlertDialog,
  AnimatedHeadingText,
  Badge,
  Button,
  PageHeader,
  Slider,
  SettingRow,
  SettingGroup,
  SettingChildren,
  ThemeChoices,
  toast,
  Toggle,
  useReducedUiMotion,
} from '@islune/ui';
import { call, settings } from '../../services/core';
import { resolveSettingsSection, settingsSections } from '../../services/settings-sections';
import { useAppStore } from '../../stores/app';
import { SyncSettings, useSyncStatus } from './SyncSettings';
import { SettingsContent } from './SettingsContent';
import { SettingsSearch, SettingsResultsSearch, SettingsSearchResults } from './SettingsSearch';
import { findSettings, navigationTools, type SettingsSearchResult } from './settings-search';
import { AttachmentCleanup } from './AttachmentCleanup';
import { BackupRestoreDialog, useBackupRestore } from './BackupRestore';
import { StorageAnalysis, storageAnalysisKey } from './StorageAnalysis';
import { StorageActions } from './StorageActions';
import { PrivacySettings } from './PrivacySettings';
import { DeveloperSettings } from './DeveloperSettings';
import { ShortcutSettings } from '../../components/ShortcutSettings';
import Plugins from '../plugins/Plugins';
import { useDesktopPreferences, type DesktopPreferences } from '../../shell/appearance';
import {
  previewWindowsTint,
  useWindowMaterialReady,
  useWindowsMaterialSupport,
  windowsTint,
} from '../../shell/window-material';

const highlightHold = 1000;
const settingWrites = new Map<
  string,
  {
    tail: Promise<void>;
    saved: Record<string, unknown>;
    pending: number;
  }
>();

export default function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const [section, title, SectionIcon] =
    resolveSettingsSection(params.get('section') ?? '') ?? settingsSections[0];
  const resultsPage = params.has('q');
  const developerPage = section === 'about' && params.get('page') === 'developer';
  const pageTitle = resultsPage ? '搜索结果' : developerPage ? '开发者选项' : title;
  const pagePosition = resultsPage
    ? -1
    : developerPage
      ? settingsSections.length
      : settingsSections.findIndex(([id]) => id === section);
  const syncPage = !resultsPage && section === 'sync';
  const syncStatus = useSyncStatus(syncPage);
  const reduceMotion = useReducedUiMotion();
  const [suggestionQuery, setSuggestionQuery] = useState('');
  const query = params.get('q') ?? suggestionQuery;
  const targetId = location.state?.settingsTarget as string | undefined;
  const contentRef = useRef<HTMLDivElement>(null);
  const developerHeading = useRef<HTMLHeadingElement>(null);
  const client = useQueryClient();
  const store = useAppStore();
  const backupRestore = useBackupRestore();
  const [restorePath, setRestorePath] = useState<string | null>(null);
  const restoreDescriptionId = useId();
  const windowMaterial = useWindowsMaterialSupport();
  const micaChildrenId = useId();
  const [animateMica, setAnimateMica] = useState(false);
  const [waitForMaterial, setWaitForMaterial] = useState(false);
  const [dataAction, setDataAction] = useState<'choose-export' | 'export' | 'integrity' | null>(
    null,
  );
  const [micaTint, setMicaTint] = useState(56);
  const [integrity, setIntegrity] = useState<{ ok: boolean; checkedAt?: string } | null>(null);
  const preferences = useDesktopPreferences();
  const micaOpen =
    windowMaterial.supported &&
    !preferences.isPending &&
    preferences.data?.windowsBackdrop !== false;
  const materialReady = useWindowMaterialReady(micaOpen);
  const showMicaTint = micaOpen && (!waitForMaterial || materialReady);
  const results = findSettings(query, showMicaTint);
  useLayoutEffect(() => {
    if (developerPage && !targetId) developerHeading.current?.focus({ preventScroll: true });
  }, [developerPage, targetId]);
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!targetId || resultsPage || !content) return;
    let highlighted: HTMLElement | undefined;
    let jumpFocus: HTMLElement | undefined;
    let frame: number | undefined;
    let timer: number | undefined;
    let cancelled = false;
    const getHighlightTransition = (target: HTMLElement) => {
      // Start the pending style transition before querying it.
      void getComputedStyle(target, '::before').opacity;
      return target
        .getAnimations({ subtree: true })
        .find(
          (animation) =>
            animation instanceof CSSTransition &&
            animation.transitionProperty === 'opacity' &&
            animation.effect instanceof KeyframeEffect &&
            animation.effect.target === target &&
            animation.effect.pseudoElement === '::before',
        );
    };
    const focusTarget = () => {
      const target = document.getElementById(targetId);
      if (!target || !content.contains(target) || !target.getClientRects().length) return;
      observer.disconnect();
      window.clearTimeout(timer);
      const row = target.getBoundingClientRect();
      const panel = content.getBoundingClientRect();
      content.scrollTop += row.top - panel.top - Math.max(12, (panel.height - row.height) / 2);
      const surface = target.matches('.setting-group')
        ? (target.querySelector<HTMLElement>('.setting-group-panel') ?? target)
        : (target.closest<HTMLElement>('.setting-children-inner') ?? target);
      surface.dataset.settingsTarget = '';
      highlighted = surface;
      const focusable = 'button:not(:disabled), input:not(:disabled), a[href]';
      const control = target.matches(focusable)
        ? target
        : target.querySelector<HTMLElement>(focusable);
      if (!control) target.tabIndex = -1;
      jumpFocus = control ?? target;
      jumpFocus.dataset.settingsJumpFocus = '';
      jumpFocus.addEventListener('blur', clearJumpFocus, { once: true });
      jumpFocus.focus({ preventScroll: true });
      const hold = () => {
        if (cancelled) return;
        timer = window.setTimeout(() => {
          delete surface.dataset.settingsHighlight;
          const clearLayer = () => {
            if (!cancelled) delete surface.dataset.settingsTarget;
          };
          const fadeOut = getHighlightTransition(surface);
          if (fadeOut) void fadeOut.finished.then(clearLayer, clearLayer);
          else clearLayer();
        }, highlightHold);
      };
      // Give the scrolled destination a paint with the highlight still transparent.
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(() => {
          surface.dataset.settingsHighlight = '';
          const fadeIn = getHighlightTransition(surface);
          if (fadeIn) void fadeIn.finished.then(hold, hold);
          else hold();
        });
      });
    };
    function clearJumpFocus() {
      if (!jumpFocus) return;
      jumpFocus.removeEventListener('blur', clearJumpFocus);
      delete jumpFocus.dataset.settingsJumpFocus;
      jumpFocus = undefined;
    }
    const observer = new MutationObserver(focusTarget);
    observer.observe(content, { childList: true, subtree: true });
    focusTarget();
    return () => {
      cancelled = true;
      observer.disconnect();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      clearJumpFocus();
      if (highlighted) {
        delete highlighted.dataset.settingsHighlight;
        delete highlighted.dataset.settingsTarget;
        highlighted = undefined;
      }
    };
  }, [location.key, resultsPage, targetId]);
  useEffect(() => {
    setAnimateMica(false);
    setWaitForMaterial(false);
  }, [section]);
  useEffect(() => {
    if (materialReady) setWaitForMaterial(false);
  }, [materialReady]);
  useEffect(() => {
    const value = windowsTint(preferences.data?.windowsBackdropTint);
    setMicaTint((current) => (Math.round(current) === Math.round(value) ? current : value));
  }, [preferences.data?.windowsBackdropTint]);
  function changeMicaTint(value: number) {
    const next = windowsTint(value);
    setMicaTint(next);
    previewWindowsTint(next);
  }

  const general = useQuery({
    queryKey: ['general'],
    queryFn: () => settings.get<Record<string, unknown>>('general.preferences'),
  });
  const notifications = useQuery({
    queryKey: ['notification.preferences'],
    queryFn: () => settings.get<Record<string, unknown>>('notifications.preferences'),
  });
  const info = useQuery({
    queryKey: ['data.info'],
    queryFn: () => call<{ dataDirectory: string }>('data_info'),
    enabled: !resultsPage && section === 'data',
    retry: false,
  });
  async function writeSetting(key: string, queryKey: string, values: Record<string, unknown>) {
    // Reflect the gesture immediately. Serialize full-setting snapshots so rapid
    // changes cannot overwrite one another while native IPC is still in flight.
    const current = client.getQueryData<Record<string, unknown>>([queryKey]) || {};
    let queue = settingWrites.get(key);
    if (!queue) {
      queue = { tail: Promise.resolve(), saved: current, pending: 0 };
      settingWrites.set(key, queue);
    }
    if (!queue.pending) queue.saved = current;
    void client.cancelQueries({ queryKey: [queryKey] });
    const next = { ...current, ...values };
    const optimistic = client.setQueryData([queryKey], next);
    queue.pending++;
    const write = queue.tail.then(async () => {
      await settings.set(key, next);
    });
    queue.tail = write.catch(() => {});
    try {
      await write;
      queue.saved = next;
    } catch (e) {
      if (client.getQueryData([queryKey]) === optimistic)
        client.setQueryData([queryKey], queue.saved);
      store.notify((e as Error).message, 'error');
    } finally {
      queue.pending--;
      if (!queue.pending) {
        settingWrites.delete(key);
        void client.invalidateQueries({ queryKey: [queryKey] });
      }
    }
  }
  function setPreference(values: Partial<DesktopPreferences>) {
    return writeSetting('ui.preferences', 'preferences', { ...values });
  }
  function setGeneral(key: string, value: unknown) {
    return writeSetting('general.preferences', 'general', { [key]: value });
  }
  function openSearchResult(result: SettingsSearchResult) {
    setSuggestionQuery('');
    setParams(
      result.subpage
        ? { section: result.section, page: result.subpage }
        : { section: result.section },
      { state: { settingsTarget: result.id } },
    );
  }
  function changeResultsQuery(q: string) {
    contentRef.current?.scrollTo(0, 0);
    setParams({ q }, { replace: true });
  }
  const order = [
    ...new Set([
      ...(preferences.data?.navigationOrder || []),
      ...navigationTools.map(([path]) => path),
    ]),
  ].filter((path) => navigationTools.some(([id]) => id === path));
  async function moveTool(path: string, direction: number) {
    const next = [...order];
    const at = next.indexOf(path),
      target = at + direction;
    if (at < 0 || target < 0 || target >= next.length) return;
    [next[at], next[target]] = [next[target], next[at]];
    await setPreference({ navigationOrder: next });
  }
  async function backupExport() {
    setDataAction('choose-export');
    try {
      const id = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
      const time = new Date().toISOString().slice(0, 19).replaceAll(/[-:]/g, '').replace('T', '-');
      const path = await save({
        defaultPath: `Islune-${id}-${time}Z.islune-backup`,
        filters: [{ name: 'Islune 加密备份', extensions: ['islune-backup'] }],
      });
      if (!path) return;
      setDataAction('export');
      const exporting = call('backup_export', { path }).then(() => {
        void client.invalidateQueries({ queryKey: storageAnalysisKey });
      });
      toast.promise(exporting, {
        loading: '正在导出备份…',
        success: '加密备份已导出，请同时保管恢复密钥',
        error: (error) => (error as Error).message,
      });
      await exporting.catch(() => undefined);
    } catch (e) {
      toast.danger((e as Error).message);
    } finally {
      setDataAction(null);
    }
  }
  async function chooseBackup() {
    try {
      const path = await open({
        multiple: false,
        filters: [{ name: 'Islune 加密备份', extensions: ['islune-backup', 'enc'] }],
      });
      if (typeof path === 'string') setRestorePath(path);
    } catch (error) {
      toast.danger((error as Error).message);
    }
  }
  const heading = (
    <div data-settings-heading className="settings-menu-heading">
      <h2
        className={resultsPage ? 'settings-results-heading' : 'settings-menu-heading'}
        aria-label={developerPage ? `关于 ${pageTitle}` : pageTitle}
        ref={developerPage ? developerHeading : undefined}
        tabIndex={developerPage ? -1 : undefined}
      >
        {!resultsPage && <SectionIcon size={22} aria-hidden="true" />}
        {developerPage && (
          <>
            <Link className="settings-parent-link" to="/settings?section=about">
              关于
            </Link>
            <ChevronRight size={16} aria-hidden="true" />
          </>
        )}
        <AnimatedHeadingText title={pageTitle} />
      </h2>
      {syncPage && (
        <Badge color={syncStatus.data?.phase === 'idle' ? 'green' : 'gray'}>
          {syncStatus.data?.phase === 'idle' ? '就绪' : syncStatus.data?.phase || '未连接'}
        </Badge>
      )}
    </div>
  );
  return (
    <div className="settings-page">
      <PageHeader title="设置" />
      <div className="settings-layout">
        <div className="settings-search-bar">
          <SettingsSearch
            query={query}
            results={results}
            onQueryChange={resultsPage ? changeResultsQuery : setSuggestionQuery}
            onSelect={openSearchResult}
            onShowAll={() => setParams({ q: query.trim() })}
          />
        </div>
        <nav className="settings-nav" aria-label="设置分类">
          {settingsSections.map(([id, label, Icon]) => (
            <Button
              variant="ghost"
              className={!resultsPage && section === id ? 'active' : ''}
              aria-current={!resultsPage && section === id ? 'page' : undefined}
              key={id}
              onClick={() => {
                setSuggestionQuery('');
                setParams({ section: id });
              }}
            >
              <Icon size={16} aria-hidden="true" />
              {label}
            </Button>
          ))}
        </nav>
        <SettingsContent
          heading={heading}
          label={`${pageTitle}内容`}
          viewportRef={contentRef}
          position={pagePosition}
          skipMotion={reduceMotion || !!targetId}
          targetId={targetId}
        >
          {resultsPage ? (
            <>
              <div className="settings-results-header">
                <SettingsResultsSearch query={query} onQueryChange={changeResultsQuery} />
              </div>
              <SettingsSearchResults query={query} results={results} onSelect={openSearchResult} />
            </>
          ) : syncPage ? (
            <SyncSettings status={syncStatus} />
          ) : (
            <section className="settings-panel surface">
              {section === 'general' && (
                <>
                  <SettingGroup title="语言与地区">
                    <SettingRow
                      id="setting-language"
                      title="界面语言"
                      description="当前提供简体中文界面"
                    >
                      <Badge color="gray">简体中文</Badge>
                    </SettingRow>
                  </SettingGroup>
                  <SettingGroup title="启动与窗口">
                    <SettingRow
                      id="setting-close-to-tray"
                      title="关闭主窗口后留在托盘"
                      description="继续接收提醒与执行同步；托盘菜单可完全退出"
                    >
                      <Toggle
                        checked={general.data?.closeToTray !== false}
                        onChange={(v) => setGeneral('closeToTray', v)}
                      />
                    </SettingRow>
                    <SettingRow
                      id="setting-restore-session"
                      title="启动时恢复页面"
                      description="回到上一次打开的工具"
                    >
                      <Toggle
                        checked={general.data?.restoreSession !== false}
                        onChange={(v) => setGeneral('restoreSession', v)}
                      />
                    </SettingRow>
                  </SettingGroup>
                </>
              )}
              {section === 'appearance' && (
                <>
                  <SettingGroup id="setting-theme" title="界面主题">
                    <ThemeChoices
                      value={preferences.data?.theme}
                      disabled={!preferences.isSuccess}
                      onChange={(theme) => void setPreference({ theme })}
                    />
                    <SettingRow id="setting-accent-color" title="主题色">
                      <AccentChoice
                        value={preferences.data?.accentColor}
                        disabled={!preferences.isSuccess}
                        onChange={(accentColor) => void setPreference({ accentColor })}
                      />
                    </SettingRow>
                  </SettingGroup>
                  <SettingGroup title="界面与材质">
                    <SettingRow
                      id="setting-mica"
                      title="启用 Windows 云母材质"
                      description={
                        windowMaterial.supported
                          ? '为标题栏和侧边栏添加柔和的壁纸色彩'
                          : '仅 Windows 11 桌面版支持云母材质'
                      }
                    >
                      <Toggle
                        checked={micaOpen}
                        aria-expanded={micaOpen}
                        aria-controls={micaChildrenId}
                        disabled={!windowMaterial.supported || preferences.isPending}
                        onChange={(value) => {
                          setAnimateMica(true);
                          setWaitForMaterial(value);
                          return setPreference({ windowsBackdrop: value });
                        }}
                      />
                    </SettingRow>
                    <SettingChildren
                      open={showMicaTint}
                      animated={animateMica}
                      id={micaChildrenId}
                      label="云母材质子设置"
                    >
                      <SettingRow
                        id="setting-mica-tint"
                        title="着色程度"
                        description="调节壁纸色彩的显示强度"
                      >
                        <div className="setting-slider-control">
                          <Slider
                            aria-label="云母材质着色程度"
                            min={0}
                            max={100}
                            step={1}
                            value={micaTint}
                            aria-valuetext={`${Math.round(micaTint)}%`}
                            onChange={(event) => changeMicaTint(event.currentTarget.valueAsNumber)}
                            onValueCommit={(value) =>
                              void setPreference({ windowsBackdropTint: Math.round(value) })
                            }
                          />
                          <output aria-hidden="true">{Math.round(micaTint)}%</output>
                        </div>
                      </SettingRow>
                    </SettingChildren>
                  </SettingGroup>
                  <SettingGroup title="辅助功能">
                    <SettingRow
                      id="setting-reduce-motion"
                      title="减少动态效果"
                      description="关闭复杂动画，保留即时操作反馈"
                    >
                      <Toggle
                        checked={!!preferences.data?.reduceMotion}
                        onChange={(v) => setPreference({ reduceMotion: v })}
                      />
                    </SettingRow>
                    <SettingRow
                      id="setting-reduce-transparency"
                      title="减少透明效果"
                      description="为窗口框架使用实色背景"
                    >
                      <Toggle
                        checked={!!preferences.data?.reduceTransparency}
                        onChange={(v) => setPreference({ reduceTransparency: v })}
                      />
                    </SettingRow>
                    <SettingRow
                      id="setting-high-contrast"
                      title="高对比度"
                      description="增强边界与辅助文字的可读性"
                    >
                      <Toggle
                        checked={!!preferences.data?.highContrast}
                        onChange={(v) => setPreference({ highContrast: v })}
                      />
                    </SettingRow>
                  </SettingGroup>
                </>
              )}
              {section === 'home-navigation' && (
                <>
                  <SettingGroup title="导航入口" description="隐藏入口不会删除插件或数据">
                    {order.map((path) => {
                      const title = navigationTools.find(([id]) => id === path)![1];
                      return (
                        <SettingRow
                          key={path}
                          id={`setting-show-${path.slice(1)}`}
                          title={`显示${title}`}
                        >
                          <Toggle
                            checked={!preferences.data?.hiddenNavigation?.includes(path)}
                            onChange={(value) =>
                              setPreference({
                                hiddenNavigation: value
                                  ? (preferences.data?.hiddenNavigation || []).filter(
                                      (item) => item !== path,
                                    )
                                  : [...(preferences.data?.hiddenNavigation || []), path],
                              })
                            }
                          />
                        </SettingRow>
                      );
                    })}
                  </SettingGroup>
                  <SettingGroup title="排列顺序">
                    {order
                      .map((path) => [path, navigationTools.find(([id]) => id === path)![1]])
                      .map(([path, title]) => (
                        <SettingRow key={path} id={`setting-order-${path.slice(1)}`} title={title}>
                          <div className="settings-reorder-actions">
                            <Button
                              aria-label={`上移${title}`}
                              title={`上移${title}`}
                              disabled={order.indexOf(path) === 0}
                              onClick={() => moveTool(path, -1)}
                            >
                              <ArrowUp size={15} />
                            </Button>
                            <Button
                              aria-label={`下移${title}`}
                              title={`下移${title}`}
                              disabled={order.indexOf(path) === order.length - 1}
                              onClick={() => moveTool(path, 1)}
                            >
                              <ArrowDown size={15} />
                            </Button>
                          </div>
                        </SettingRow>
                      ))}
                  </SettingGroup>
                </>
              )}
              {section === 'plugins' && <Plugins />}
              {section === 'shortcuts' && <ShortcutSettings />}
              {section === 'notifications' && (
                <SettingGroup
                  title="提醒设置"
                  footer="完全退出程序后将停止提醒，下一次启动时会检查错过的通知。"
                >
                  <SettingRow
                    id="setting-system-notifications"
                    title="系统通知"
                    description="向操作系统发送日程、订阅和插件提醒"
                  >
                    <Toggle
                      checked={notifications.data?.enabled !== false}
                      onChange={(enabled) =>
                        writeSetting('notifications.preferences', 'notification.preferences', {
                          enabled,
                        })
                      }
                    />
                  </SettingRow>
                  <SettingRow
                    id="setting-do-not-disturb"
                    title="勿扰模式"
                    description="暂缓系统通知，应用内通知仍会保留"
                  >
                    <Toggle
                      checked={!!notifications.data?.doNotDisturb}
                      onChange={(doNotDisturb) =>
                        writeSetting('notifications.preferences', 'notification.preferences', {
                          doNotDisturb,
                        })
                      }
                    />
                  </SettingRow>
                </SettingGroup>
              )}
              {section === 'data' && (
                <>
                  <StorageAnalysis />
                  <SettingGroup title="本地存储">
                    <SettingRow
                      id="setting-data-directory"
                      title="数据目录"
                      description={
                        info.data?.dataDirectory ??
                        (info.isError ? '数据目录暂不可用' : '正在读取…')
                      }
                    >
                      <Button
                        onClick={() =>
                          call('open_data_directory').catch((e) => store.notify(e.message, 'error'))
                        }
                      >
                        <FolderOpen size={14} />
                        打开目录
                      </Button>
                    </SettingRow>
                    <StorageActions
                      currentDirectory={info.data?.dataDirectory}
                      disabled={!!dataAction}
                    />
                  </SettingGroup>
                  <SettingGroup title="维护与清理">
                    <SettingRow
                      id="setting-integrity"
                      title="数据完整性检查"
                      description={
                        integrity
                          ? integrity.ok
                            ? '检查通过，数据完整'
                            : '检查发现问题，请保留备份并检查日志'
                          : '检查 SQLite 数据库及外键关系'
                      }
                    >
                      <Button
                        busy={dataAction === 'integrity'}
                        disabled={dataAction !== null}
                        onClick={async () => {
                          setDataAction('integrity');
                          try {
                            setIntegrity(await call('data_integrity'));
                          } catch (e) {
                            store.notify((e as Error).message, 'error');
                          } finally {
                            setDataAction(null);
                          }
                        }}
                      >
                        立即检查
                      </Button>
                    </SettingRow>
                    <SettingRow
                      id="setting-clear-cache"
                      title="清理缓存"
                      description="仅清理当前应用缓存，不删除个人数据和附件"
                    >
                      <Button
                        onClick={async () => {
                          try {
                            await call('cache_clear');
                            void client.invalidateQueries({ queryKey: storageAnalysisKey });
                            store.notify('缓存已清理');
                          } catch (error) {
                            store.notify((error as Error).message, 'error');
                          }
                        }}
                      >
                        清理缓存
                      </Button>
                    </SettingRow>
                    <AttachmentCleanup />
                  </SettingGroup>
                  <SettingGroup title="导出与恢复">
                    <SettingRow
                      id="setting-export-backup"
                      title="导出完整加密备份"
                      description="包含数据库、附件、主页布局与插件 Schema"
                    >
                      <Button
                        busy={dataAction === 'export'}
                        disabled={dataAction !== null}
                        onClick={backupExport}
                      >
                        {dataAction !== 'export' && <Download size={15} aria-hidden="true" />}
                        导出
                      </Button>
                    </SettingRow>
                    <SettingRow
                      id="setting-restore-backup"
                      title="恢复备份"
                      description="先保存当前数据的安全快照，再恢复；需要对应恢复密钥"
                    >
                      <Button
                        busy={!!backupRestore.task}
                        disabled={dataAction !== null}
                        onClick={chooseBackup}
                      >
                        {!backupRestore.task && <Upload size={15} aria-hidden="true" />}
                        选择备份
                      </Button>
                    </SettingRow>
                  </SettingGroup>
                </>
              )}
              {section === 'privacy' && <PrivacySettings />}
              {developerPage && <DeveloperSettings />}
              {section === 'about' && !developerPage && (
                <>
                  <SettingGroup id="setting-app-info" title="应用信息" padded>
                    <div className="brand settings-about-brand">
                      <div className="brand-symbol">✦</div>
                      <div className="brand-name">
                        Islune - 星序<small>0.1.0 · LOCAL FIRST</small>
                      </div>
                    </div>
                    <p className="muted">一个属于自己的、有序而自由的个人桌面工具。</p>
                  </SettingGroup>
                  <SettingGroup title="技术与生态">
                    <SettingRow
                      id="setting-tech-stack"
                      title="技术栈"
                      description="Tauri 2 · React · Rust · SQLite"
                    />
                    <SettingRow
                      id="setting-font"
                      title="界面字体"
                      description="HarmonyOS Sans · 华为终端有限公司"
                    />
                    <SettingRow
                      id="setting-plugin-ecosystem"
                      title="插件生态"
                      description="官方功能可自由启用，第三方插件通过受控 API 扩展"
                    />
                  </SettingGroup>
                  <SettingGroup title="高级">
                    <SettingRow
                      id="setting-developer-options"
                      title="开发者选项"
                      description="预演设置动效，查看运行环境"
                    >
                      <Button
                        aria-label="进入开发者选项"
                        onClick={() => setParams({ section: 'about', page: 'developer' })}
                      >
                        进入 <ChevronRight size={14} aria-hidden="true" />
                      </Button>
                    </SettingRow>
                  </SettingGroup>
                </>
              )}
            </section>
          )}
        </SettingsContent>
      </div>
      <AlertDialog>
        <AlertDialog.Backdrop
          isOpen={restorePath !== null}
          isKeyboardDismissDisabled={false}
          onOpenChange={(open) => {
            if (!open) setRestorePath(null);
          }}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog
              className="storage-operation-dialog"
              aria-describedby={restoreDescriptionId}
            >
              <AlertDialog.Header>
                <AlertDialog.Icon status="warning" />
                <AlertDialog.Heading>恢复备份？</AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body
                id={restoreDescriptionId}
                className="storage-operation-dialog__body"
              >
                <p>星序会先为当前数据创建一份安全备份，再用所选备份中的内容替换本机数据。</p>
                <p>如果恢复的是其他数据库的备份，星序会暂停自动同步和云端自动备份。</p>
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button autoFocus onClick={() => setRestorePath(null)}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    if (restorePath === null) return;
                    setRestorePath(null);
                    void backupRestore.run(restorePath);
                  }}
                >
                  恢复备份
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
      {backupRestore.task && (
        <BackupRestoreDialog
          task={backupRestore.task}
          onRetry={(key) => {
            if (backupRestore.task) void backupRestore.run(backupRestore.task.path, key);
          }}
          onComplete={backupRestore.complete}
          onDismissKeyPrompt={backupRestore.dismissKeyPrompt}
        />
      )}
    </div>
  );
}
