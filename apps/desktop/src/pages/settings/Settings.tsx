import { useEffect, useId, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  FolderOpen,
  HardDrive,
  Moon,
  Shield,
  Sun,
  Upload,
} from 'lucide-react';
import {
  Badge,
  Button,
  confirmDialog,
  Empty,
  GlassSlider,
  Input,
  SettingRow,
  SettingGroup,
  SettingChildren,
  Toggle,
} from '@islune/ui';
export { SettingRow, Toggle } from '@islune/ui';
import { PageHeader } from '../../components/PageHeader';
import { QueryError } from '../../components/QueryState';
import { call, settings } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { SyncSettings } from './SyncSettings';
import { AttachmentCleanup } from './AttachmentCleanup';
import { ShortcutSettings } from '../../components/ShortcutSettings';
import { PluginSettings } from '../../components/PluginContributions';
import {
  previewWindowsTint,
  useWindowMaterialReady,
  useWindowsMaterialSupport,
  windowsTint,
} from '../../shell/window-material';

const sections = [
  ['general', '通用'],
  ['appearance', '外观'],
  ['sidebar', '侧边栏'],
  ['shortcuts', '快捷键'],
  ['notifications', '通知'],
  ['data', '数据管理'],
  ['sync', '备份与同步'],
  ['plugins', '插件设置'],
  ['permissions', '插件权限'],
  ['privacy', '隐私与安全'],
  ['about', '关于'],
];
const tools = [
  ['/notes', '笔记'],
  ['/calendar', '日程与任务'],
  ['/ideas', '碎片想法'],
  ['/subscriptions', '订阅与开销'],
  ['/whiteboard', '白板'],
];
interface Preferences {
  theme?: string;
  collapsed?: boolean;
  reduceMotion?: boolean;
  reduceTransparency?: boolean;
  highContrast?: boolean;
  glassBlur?: number;
  windowsBackdrop?: boolean;
  windowsBackdropTint?: number;
  hiddenNavigation?: string[];
  navigationOrder?: string[];
}
export default function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const section = params.get('section') || 'general';
  const client = useQueryClient();
  const store = useAppStore();
  const windowMaterial = useWindowsMaterialSupport();
  const micaChildrenId = useId();
  const [animateMica, setAnimateMica] = useState(false);
  const [waitForMaterial, setWaitForMaterial] = useState(false);
  const settingWrites = useRef(
    new Map<
      string,
      {
        tail: Promise<void>;
        saved: Record<string, unknown>;
        pending: number;
      }
    >(),
  );
  const [busy, setBusy] = useState(false);
  const [glassBlur, setGlassBlur] = useState(10);
  const [micaTint, setMicaTint] = useState(56);
  const [integrity, setIntegrity] = useState<{ ok: boolean; checkedAt?: string } | null>(null);
  const preferences = useQuery({
    queryKey: ['preferences'],
    queryFn: () => settings.get<Preferences>('ui.preferences'),
  });
  const micaOpen =
    windowMaterial.supported &&
    !preferences.isPending &&
    preferences.data?.windowsBackdrop !== false;
  const materialReady = useWindowMaterialReady(micaOpen);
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
  useEffect(() => {
    const value = preferences.data?.glassBlur;
    const next = typeof value === 'number' ? Math.max(0, Math.min(20, value)) : 10;
    // Saving an integer must not snap the continuously positioned thumb back.
    setGlassBlur((current) => (Math.round(current) === Math.round(next) ? current : next));
  }, [preferences.data?.glassBlur]);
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
    queryFn: () =>
      call<{
        databasePath: string;
        databaseSize: number;
        attachmentCount: number;
        attachmentBytes: number;
        dataDirectory: string;
        pluginCount: number;
      }>('data_info'),
    enabled: section === 'data',
  });
  async function writeSetting(key: string, queryKey: string, values: Record<string, unknown>) {
    // Reflect the gesture immediately. Serialize full-setting snapshots so rapid
    // changes cannot overwrite one another while native IPC is still in flight.
    const current = client.getQueryData<Record<string, unknown>>([queryKey]) || {};
    let queue = settingWrites.current.get(key);
    if (!queue) {
      queue = { tail: Promise.resolve(), saved: current, pending: 0 };
      settingWrites.current.set(key, queue);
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
      if (!queue.pending) void client.invalidateQueries({ queryKey: [queryKey] });
    }
  }
  function setPreference(values: Partial<Preferences>) {
    return writeSetting('ui.preferences', 'preferences', {
      theme: 'light',
      collapsed: store.collapsed,
      ...values,
    });
  }
  function setGeneral(key: string, value: unknown) {
    return writeSetting('general.preferences', 'general', { [key]: value });
  }
  const order = [
    ...new Set([...(preferences.data?.navigationOrder || []), ...tools.map(([path]) => path)]),
  ].filter((path) => tools.some(([id]) => id === path));
  async function moveTool(path: string, direction: number) {
    const next = [...order];
    const at = next.indexOf(path),
      target = at + direction;
    if (at < 0 || target < 0 || target >= next.length) return;
    [next[at], next[target]] = [next[target], next[at]];
    await setPreference({ navigationOrder: next });
  }
  async function backupExport() {
    const path = await save({
      defaultPath: `Islune-${new Date().toLocaleDateString('en-CA')}.islune-backup`,
      filters: [{ name: 'Islune 加密备份', extensions: ['islune-backup'] }],
    });
    if (!path) return;
    setBusy(true);
    try {
      await call('backup_export', { path });
      store.notify('加密备份已导出，请同时保管恢复密钥');
    } catch (e) {
      store.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function restore() {
    const path = await open({
      multiple: false,
      filters: [{ name: 'Islune 加密备份', extensions: ['islune-backup', 'enc'] }],
    });
    if (
      typeof path !== 'string' ||
      !(await confirmDialog({
        title: '恢复备份？',
        description: '恢复前将先备份当前数据，再替换当前内容。重新同步后会接收远端后续变更。',
        confirmLabel: '恢复备份',
      }))
    )
      return;
    setBusy(true);
    try {
      await call('backup_restore', { path });
      await client.invalidateQueries();
      store.notify('恢复完成，原当前数据已保留安全备份');
    } catch (e) {
      store.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader title="设置" description="按照自己的习惯，安排每一个细节。" />
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分类">
          {sections.map(([id, title]) => (
            <button
              className={section === id ? 'active' : ''}
              aria-current={section === id ? 'page' : undefined}
              key={id}
              onClick={() => setParams({ section: id })}
            >
              {title}
            </button>
          ))}
        </nav>
        <div className="settings-menu-content">
          {section === 'sync' ? (
            <SyncSettings />
          ) : (
            <section className="settings-panel surface">
              <h2>{sections.find((s) => s[0] === section)?.[1] || '通用'}</h2>
              <p>
                {section === 'appearance'
                  ? '保持清晰，也保留一点柔和。'
                  : section === 'data'
                    ? '你的数据始终保存在本机，可随时检查、导出与恢复。'
                    : '所有更改会自动保存。'}
              </p>
              {section === 'general' && (
                <>
                  <SettingGroup title="语言与地区">
                    <SettingRow title="界面语言" description="当前提供简体中文界面">
                      <Badge color="gray">简体中文</Badge>
                    </SettingRow>
                  </SettingGroup>
                  <SettingGroup title="启动与窗口">
                    <SettingRow
                      title="关闭主窗口后留在托盘"
                      description="继续接收提醒与执行同步；托盘菜单可完全退出"
                    >
                      <Toggle
                        checked={general.data?.closeToTray !== false}
                        onChange={(v) => setGeneral('closeToTray', v)}
                      />
                    </SettingRow>
                    <SettingRow title="启动时恢复页面" description="回到上一次打开的工具">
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
                  <SettingGroup title="界面与材质">
                    <SettingRow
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
                      open={micaOpen && (!waitForMaterial || materialReady)}
                      animated={animateMica}
                      id={micaChildrenId}
                      label="云母材质子设置"
                    >
                      <SettingRow title="着色程度" description="调节壁纸色彩的显示强度">
                        <div className="setting-slider-control">
                          <GlassSlider
                            aria-label="云母材质着色程度"
                            min={0}
                            max={100}
                            step="any"
                            value={micaTint}
                            aria-valuetext={`${Math.round(micaTint)}%`}
                            onChange={(event) => changeMicaTint(event.currentTarget.valueAsNumber)}
                            onKeyDown={(event) => {
                              if (
                                !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(
                                  event.key,
                                )
                              )
                                return;
                              event.preventDefault();
                              const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
                              const increasing =
                                event.key === 'ArrowUp' ||
                                event.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
                              changeMicaTint(Math.round(micaTint) + (increasing ? 1 : -1));
                            }}
                            onValueCommit={(value) =>
                              void setPreference({ windowsBackdropTint: Math.round(value) })
                            }
                          />
                          <output aria-hidden="true">{Math.round(micaTint)}%</output>
                        </div>
                      </SettingRow>
                    </SettingChildren>
                    <SettingRow title="界面背景" description="页面采用纯白背景">
                      <Badge color="gray">纯白</Badge>
                    </SettingRow>
                    <SettingRow
                      title="背景柔和度"
                      description="调节顶部消息提示的背景；对话框保持清透玻璃"
                    >
                      <div className="setting-slider-control">
                        <GlassSlider
                          aria-label="背景柔和度"
                          min={0}
                          max={20}
                          step="any"
                          disabled={preferences.isPending}
                          value={glassBlur}
                          aria-valuetext={`${Math.round(glassBlur)} 像素`}
                          onChange={(event) => setGlassBlur(event.currentTarget.valueAsNumber)}
                          onKeyDown={(event) => {
                            if (
                              !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(
                                event.key,
                              )
                            )
                              return;
                            event.preventDefault();
                            const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
                            const increasing =
                              event.key === 'ArrowUp' ||
                              event.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
                            setGlassBlur((current) =>
                              Math.max(
                                0,
                                Math.min(20, Math.round(current) + (increasing ? 1 : -1)),
                              ),
                            );
                          }}
                          onValueCommit={(value) =>
                            void setPreference({ glassBlur: Math.round(value) })
                          }
                        />
                        <output aria-hidden="true">{Math.round(glassBlur)} px</output>
                      </div>
                    </SettingRow>
                  </SettingGroup>
                  <SettingGroup title="辅助功能">
                    <SettingRow title="减少动态效果" description="关闭复杂动画，保留即时操作反馈">
                      <Toggle
                        checked={!!preferences.data?.reduceMotion}
                        onChange={(v) => setPreference({ reduceMotion: v })}
                      />
                    </SettingRow>
                    <SettingRow title="减少透明效果" description="为玻璃面板使用实色背景">
                      <Toggle
                        checked={!!preferences.data?.reduceTransparency}
                        onChange={(v) => setPreference({ reduceTransparency: v })}
                      />
                    </SettingRow>
                    <SettingRow title="高对比度" description="增强边界与辅助文字的可读性">
                      <Toggle
                        checked={!!preferences.data?.highContrast}
                        onChange={(v) => setPreference({ highContrast: v })}
                      />
                    </SettingRow>
                  </SettingGroup>
                </>
              )}
              {section === 'sidebar' && (
                <>
                  <SettingGroup title="导航入口" description="隐藏入口不会删除插件或数据">
                    {order.map((path) => {
                      const title = tools.find(([id]) => id === path)![1];
                      return (
                        <SettingRow key={path} title={`显示${title}`}>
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
                      .map((path) => [path, tools.find(([id]) => id === path)![1]])
                      .map(([path, title]) => (
                        <SettingRow key={path} title={title}>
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
              {section === 'plugins' && (
                <SettingGroup title="插件设置入口" padded>
                  <PluginSettings showHeading={false} />
                </SettingGroup>
              )}
              {section === 'shortcuts' && <ShortcutSettings />}
              {section === 'notifications' && (
                <>
                  <SettingGroup title="提醒方式">
                    <SettingRow title="系统通知" description="向操作系统发送日程、订阅和插件提醒">
                      <Toggle
                        checked={notifications.data?.enabled !== false}
                        onChange={(enabled) =>
                          writeSetting('notifications.preferences', 'notification.preferences', {
                            enabled,
                          })
                        }
                      />
                    </SettingRow>
                  </SettingGroup>
                  <SettingGroup
                    title="勿扰设置"
                    footer="完全退出程序后将停止提醒，下一次启动时会检查错过的通知。"
                  >
                    <SettingRow title="勿扰模式" description="暂缓系统通知，应用内通知仍会保留">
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
                </>
              )}
              {section === 'data' && (
                <>
                  <QueryError error={info.error} retry={info.refetch} />
                  <SettingGroup title="本地存储">
                    <SettingRow
                      title="数据库位置"
                      description={info.data?.databasePath || '正在读取…'}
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
                    <SettingRow
                      title="数据库大小"
                      description={`${((info.data?.databaseSize || 0) / 1024 / 1024).toFixed(2)} MB`}
                    />
                    <SettingRow
                      title="附件"
                      description={`${info.data?.attachmentCount || 0} 个 · ${((info.data?.attachmentBytes || 0) / 1024 / 1024).toFixed(2)} MB`}
                    />
                  </SettingGroup>
                  <SettingGroup title="维护与清理">
                    <SettingRow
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
                        busy={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            setIntegrity(await call('data_integrity'));
                          } catch (e) {
                            store.notify((e as Error).message, 'error');
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        立即检查
                      </Button>
                    </SettingRow>
                    <SettingRow
                      title="清理缓存"
                      description="仅清理当前应用缓存，不删除个人数据和附件"
                    >
                      <Button
                        onClick={async () => {
                          await call('cache_clear');
                          store.notify('缓存已清理');
                        }}
                      >
                        清理缓存
                      </Button>
                    </SettingRow>
                    <AttachmentCleanup />
                  </SettingGroup>
                  <SettingGroup title="导出与恢复">
                    <SettingRow
                      title="导出完整加密备份"
                      description="包含数据库、附件、主页布局与插件 Schema"
                    >
                      <Button busy={busy} onClick={backupExport}>
                        <Download size={14} />
                        导出
                      </Button>
                    </SettingRow>
                    <SettingRow
                      title="恢复备份"
                      description="先保存当前数据的安全快照，再恢复；需要对应恢复密钥"
                    >
                      <Button busy={busy} onClick={restore}>
                        <Upload size={14} />
                        选择备份
                      </Button>
                    </SettingRow>
                  </SettingGroup>
                </>
              )}
              {section === 'permissions' && (
                <SettingGroup title="授权管理" padded>
                  <Empty
                    title="按插件管理授权"
                    description="可以查看插件声明的权限，并随时撤销授权。"
                    action={
                      <Button
                        onClick={() => {
                          window.history.pushState({}, '', '/plugins');
                          window.dispatchEvent(new PopStateEvent('popstate'));
                        }}
                      >
                        打开插件管理
                      </Button>
                    }
                  />
                </SettingGroup>
              )}
              {section === 'privacy' && (
                <>
                  <SettingGroup
                    title="本地数据"
                    footer="本机数据库采用 SQLite，由当前操作系统用户权限保护。请妥善保管设备和导出的恢复密钥。"
                  >
                    <SettingRow
                      title="本地优先"
                      description="离线时笔记、日程和其他本地功能继续可用"
                    >
                      <CheckCircle2 color="#62a07a" size={18} />
                    </SettingRow>
                  </SettingGroup>
                  <SettingGroup title="加密与密钥">
                    <SettingRow
                      title="云端数据加密"
                      description="上传前完成客户端认证加密，S3 凭据和加密密钥独立保存"
                    >
                      <Shield size={18} />
                    </SettingRow>
                  </SettingGroup>
                  <SettingGroup title="插件隔离">
                    <SettingRow
                      title="第三方插件权限"
                      description="插件代码隔离运行，不能直接访问数据库文件或其他插件表"
                    >
                      <Shield size={18} />
                    </SettingRow>
                  </SettingGroup>
                </>
              )}
              {section === 'about' && (
                <>
                  <SettingGroup title="应用信息" padded>
                    <div className="brand settings-about-brand">
                      <div className="brand-symbol">✦</div>
                      <div className="brand-name">
                        Islune - 星序<small>0.1.0 · LOCAL FIRST</small>
                      </div>
                    </div>
                    <p className="muted">一个属于自己的、有序而自由的个人桌面工具。</p>
                  </SettingGroup>
                  <SettingGroup title="技术与生态">
                    <SettingRow title="技术栈" description="Tauri 2 · React · Rust · SQLite" />
                    <SettingRow
                      title="插件生态"
                      description="官方功能可自由启用，第三方插件通过受控 API 扩展"
                    />
                  </SettingGroup>
                </>
              )}
            </section>
          )}
        </div>
      </div>
    </>
  );
}
