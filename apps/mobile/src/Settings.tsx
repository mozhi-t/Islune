import {
  AccentChoice,
  Button,
  Dialog,
  DialogFooter,
  Field,
  IconButton,
  Input,
  QueryError,
  Switch,
  ThemeChoices,
  confirmDialog,
} from '@islune/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Bell,
  ChevronRight,
  Cloud,
  Database,
  Info,
  Paintbrush,
  Puzzle,
  Upload,
  type LucideIcon,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { PluginManifest } from '@islune/plugin-protocol';
import {
  BackupActions,
  snapshotLabel,
  type BackupEntry,
} from '../../desktop/src/components/BackupActions';
import { PluginDataControls } from '../../desktop/src/plugin-system/PluginData';
import {
  call,
  getSetting,
  pluginPrefsKey,
  preferenceKey,
  setSetting,
  type InstalledPlugin,
  type Notify,
  type Preferences,
} from './api';
import { animateTo, motionCurve } from './motion';

const sections = {
  appearance: ['外观与辅助功能', '主题、动效和对比度', Paintbrush],
  plugins: ['插件管理', '安装、启停和权限', Puzzle],
  data: ['数据管理', '本地存储、维护与备份', Database],
  notifications: ['通知', '通知与提醒', Bell],
  sync: ['云同步', '同步偏好和连接', Cloud],
  about: ['关于 Islune', '应用版本与运行环境', Info],
} satisfies Record<string, [string, string, LucideIcon]>;

export type SettingsSection = keyof typeof sections;

export function Settings({
  panel,
  select,
  prefs,
  preferencesReady,
  plugins,
  notify,
  reduced,
}: {
  panel: SettingsSection | null;
  select: (panel: SettingsSection | null) => void;
  prefs: Preferences;
  preferencesReady: boolean;
  plugins: InstalledPlugin[];
  notify: Notify;
  reduced: boolean;
}) {
  const [transition, setTransition] = useState({ panel, retained: panel, moving: false });
  const { retained, moving } = transition;
  const stage = useRef<HTMLDivElement>(null);
  const index = useRef<HTMLDivElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const animations = useRef(new Map<HTMLElement, Animation>());
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  if (transition.panel !== panel) {
    setTransition({ panel, retained: panel ?? retained, moving: true });
  }

  useLayoutEffect(() => {
    const effects = animations.current;
    if (!moving) {
      // The outgoing layer is now hidden or unmounted, so dropping its fill cannot expose it.
      effects.forEach((animation) => animation.cancel());
      effects.clear();
      if (!panel && document.activeElement === document.body) {
        returnFocus.current?.focus({ preventScroll: true });
      }
      returnFocus.current = null;
      return;
    }
    const viewport = stage.current;
    const list = index.current;
    const contents = detail.current;
    const title = heading.current;
    if (!retained || !viewport || !list || !contents || !title) return;
    const rows = [...list.querySelectorAll<HTMLButtonElement>('[data-settings-row]')];
    const selected = rows.findIndex((row) => row.dataset.settingsRow === retained);
    const origin = rows[selected]?.querySelector<HTMLElement>('strong');
    if (!origin) return;

    const easing = motionCurve(viewport);
    const edge = list.getBoundingClientRect();
    const offsetY = (element: HTMLElement) => {
      if (!effects.has(element)) return 0;
      const transform = getComputedStyle(element).transform;
      return transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42;
    };
    const source = origin.getBoundingClientRect();
    const destination = title.parentElement!.getBoundingClientRect();
    const scale =
      parseFloat(getComputedStyle(origin).fontSize) / parseFloat(getComputedStyle(title).fontSize);
    const titleAtRow = `translate(${source.left - destination.left}px, ${source.top - offsetY(rows[selected]) - destination.top}px) scale(${scale})`;
    const rest = { transform: 'none', opacity: 1 };
    const fade = (y: number, opacity = 0) => ({
      transform: reduced ? 'none' : `translateY(${y}px)`,
      opacity,
    });
    const options = (duration: number) => ({ duration: reduced ? 90 : duration, easing });

    const exits = rows.map((row, i) => {
      const rect = row.getBoundingClientRect();
      const currentOffset = offsetY(row);
      const distance =
        i < selected
          ? edge.top - rect.bottom + currentOffset - 12
          : i > selected
            ? edge.bottom - rect.top + currentOffset + 12
            : 0;
      return fade(distance);
    });
    const flyIn = { transform: reduced ? 'none' : titleAtRow, opacity: reduced ? 0 : 1 };
    const running = [
      animateTo(title, effects, panel ? flyIn : rest, panel ? rest : flyIn, options(265)),
    ];
    rows.forEach((row, i) => {
      const closed = exits[i];
      running.push(
        animateTo(row, effects, panel ? rest : closed, panel ? closed : rest, options(235)),
      );
    });
    const listTitle = list.querySelector<HTMLElement>('.mobile-page-heading');
    if (listTitle) {
      const closed = fade(-18);
      running.push(
        animateTo(listTitle, effects, panel ? rest : closed, panel ? closed : rest, options(190)),
      );
    }
    contents.querySelectorAll<HTMLElement>('[data-settings-detail-part]').forEach((part) => {
      const closed = fade(10);
      running.push(
        animateTo(part, effects, panel ? closed : rest, panel ? rest : closed, options(200)),
      );
    });

    let active = true;
    void Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
      if (!active) return;
      returnFocus.current = panel ? null : rows[selected];
      setTransition((value) =>
        value === transition ? { panel, retained: panel, moving: false } : value,
      );
    });
    return () => {
      active = false;
    };
  }, [panel, retained, moving, reduced, transition]);

  return (
    <div className="settings-stage" ref={stage} data-moving={moving}>
      <div className="settings-layer" ref={index} hidden={!!panel && !moving} inert={!!panel}>
        <div className="mobile-page settings-page">
          <header className="mobile-page-heading">
            <h1>设置</h1>
          </header>
          <div className="settings-index">
            {Object.entries(sections).map(([key, [heading, description, Icon]]) => (
              <Button
                key={key}
                className="settings-link"
                variant="ghost"
                data-settings-row={key}
                onClick={() => select(key as SettingsSection)}
              >
                <span className="settings-icon">
                  <Icon size={20} />
                </span>
                <span className="settings-link-copy">
                  <strong data-shared={moving && key === retained}>{heading}</strong>
                  <small>{description}</small>
                </span>
                <ChevronRight aria-hidden="true" size={18} />
              </Button>
            ))}
          </div>
        </div>
      </div>
      {retained && (
        <div className="settings-layer settings-detail" ref={detail} inert={!panel}>
          <div className="mobile-page settings-page">
            <header className="mobile-page-heading">
              <div className="settings-heading">
                <IconButton
                  data-settings-detail-part
                  aria-label="返回设置"
                  onClick={() => select(null)}
                >
                  <ArrowLeft size={20} />
                </IconButton>
                <div className="settings-title-anchor">
                  <h1 ref={heading}>{sections[retained][0]}</h1>
                </div>
              </div>
            </header>
            <div data-settings-detail-part key={retained}>
              {retained === 'appearance' && (
                <Appearance prefs={prefs} notify={notify} ready={preferencesReady} />
              )}
              {retained === 'plugins' && <Plugins plugins={plugins} notify={notify} />}
              {retained === 'data' && <Data notify={notify} />}
              {retained === 'notifications' && (
                <Group title="通知与提醒">
                  <p className="mobile-secondary">Android 通知服务将在后续版本接入。</p>
                </Group>
              )}
              {retained === 'sync' && (
                <Group title="同步连接">
                  <p className="mobile-secondary">
                    云同步将在后续版本接入。本地备份可在数据管理中使用。
                  </p>
                </Group>
              )}
              {retained === 'about' && (
                <Group title="星序">
                  <Row title="版本" description="0.1.0" />
                  <Row title="平台" description="Android · Tauri 2" />
                  <Row title="本地存储" description="SQLCipher" />
                </Group>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="settings-group">
      <h2>{title}</h2>
      <div>{children}</div>
    </section>
  );
}

function Row({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="mobile-setting-row">
      <div>
        <strong>{title}</strong>
        {description && <p>{description}</p>}
      </div>
      {children}
    </div>
  );
}

function Appearance({
  prefs,
  notify,
  ready,
}: {
  prefs: Preferences;
  notify: Notify;
  ready: boolean;
}) {
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const disabled = saving || !ready;
  async function change(patch: Partial<Preferences>) {
    setSaving(true);
    const next = { ...prefs, ...patch };
    client.setQueryData([preferenceKey], next);
    try {
      await setSetting(preferenceKey, next);
    } catch (error) {
      client.setQueryData([preferenceKey], prefs);
      notify((error as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <Group title="界面主题">
        <ThemeChoices
          value={prefs.theme}
          disabled={disabled}
          onChange={(theme) => void change({ theme })}
        />
        <Row title="主题色">
          <AccentChoice
            value={prefs.accentColor}
            disabled={disabled}
            onChange={(accentColor) => void change({ accentColor })}
          />
        </Row>
      </Group>
      <Group title="辅助功能">
        <Row title="减少动态" description="缩短导航切换动画，保留淡入淡出。">
          <Switch
            aria-label="减少动态"
            checked={!!prefs.reduceMotion}
            disabled={disabled}
            onChange={(event) => void change({ reduceMotion: event.target.checked })}
          />
        </Row>
        <Row title="减少透明度" description="让底栏、菜单和浮岛保持实色。">
          <Switch
            aria-label="减少透明度"
            checked={!!prefs.reduceTransparency}
            disabled={disabled}
            onChange={(event) => void change({ reduceTransparency: event.target.checked })}
          />
        </Row>
        <Row title="高对比度" description="增强文字、边缘和焦点的对比度。">
          <Switch
            aria-label="高对比度"
            checked={!!prefs.highContrast}
            disabled={disabled}
            onChange={(event) => void change({ highContrast: event.target.checked })}
          />
        </Row>
      </Group>
    </>
  );
}

type Inspection = { id: string; inspection: { manifest: PluginManifest; signature: string } };

function Plugins({ plugins, notify }: { plugins: InstalledPlugin[]; notify: Notify }) {
  const client = useQueryClient();
  const preferences = useQuery({
    queryKey: [pluginPrefsKey],
    queryFn: () => getSetting<{ allowThirdParty?: boolean }>(pluginPrefsKey),
  });
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [allowed, setAllowed] = useState(false);
  const [manage, setManage] = useState<InstalledPlugin | null>(null);
  const [busy, setBusy] = useState(false);

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  function closeInspection() {
    const id = inspection?.id;
    setInspection(null);
    if (id) void call('plugin_cancel_install', { id }).catch(() => {});
  }

  return (
    <>
      <Group title="本地插件">
        <QueryError error={preferences.error} retry={preferences.refetch} />
        <Row title="第三方插件" description="允许从本地文件选择和安装插件包。">
          <Switch
            aria-label="允许第三方插件"
            disabled={busy || !preferences.isSuccess}
            checked={!!preferences.data?.allowThirdParty}
            onChange={(event) => {
              const allowThirdParty = event.target.checked;
              void perform(async () => {
                const value = { ...preferences.data, allowThirdParty };
                await setSetting(pluginPrefsKey, value);
                client.setQueryData([pluginPrefsKey], value);
              });
            }}
          />
        </Row>
        <Button
          variant="primary"
          disabled={!preferences.data?.allowThirdParty}
          busy={busy && !inspection && !manage}
          onClick={() =>
            void perform(async () => {
              const next = await call<Inspection | null>('plugin_inspect');
              if (!next) return;
              setPermissions(
                next.inspection.manifest.permissions.filter(
                  (permission) => permission === 'storage.own',
                ),
              );
              setAllowed(false);
              setInspection(next);
            })
          }
        >
          <Upload size={17} />
          安装插件
        </Button>
      </Group>
      <Group title="已安装">
        {!plugins.length && <p className="mobile-secondary">还没有安装插件。</p>}
        {plugins.map((plugin) => (
          <Row
            key={plugin.id}
            title={plugin.name}
            description={`${plugin.enabled ? '已启用' : '已停用'} · ${plugin.version}`}
          >
            <Button
              aria-label={`管理${plugin.name}`}
              onClick={() => {
                setManage(plugin);
                setPermissions(plugin.grantedPermissions);
              }}
            >
              管理
            </Button>
          </Row>
        ))}
      </Group>
      <Dialog
        open={!!inspection}
        title="确认安装插件"
        onOpenChange={(open) => {
          if (!open && !busy) closeInspection();
        }}
      >
        {inspection && (
          <>
            <p>
              {inspection.inspection.manifest.name} · {inspection.inspection.manifest.version}
            </p>
            <PermissionOptions
              options={inspection.inspection.manifest.permissions}
              selected={permissions}
              change={setPermissions}
              disabled={busy}
            />
            {inspection.inspection.signature === 'unsigned' && (
              <Row title="安装未签名的插件" description="请确认你信任此插件的来源。">
                <Switch
                  aria-label="确认安装未签名插件"
                  checked={allowed}
                  disabled={busy}
                  onChange={(event) => setAllowed(event.target.checked)}
                />
              </Row>
            )}
          </>
        )}
        <DialogFooter>
          <Button disabled={busy} onClick={closeInspection}>
            取消
          </Button>
          <Button
            variant="primary"
            busy={busy}
            disabled={inspection?.inspection.signature === 'unsigned' && !allowed}
            onClick={() => {
              if (!inspection) return;
              void perform(async () => {
                try {
                  await call('plugin_install', {
                    id: inspection.id,
                    permissions,
                    allowUnsigned: allowed,
                  });
                } finally {
                  setInspection(null);
                }
                notify('插件已安装');
              });
            }}
          >
            安装
          </Button>
        </DialogFooter>
      </Dialog>
      <Dialog
        open={!!manage}
        title={manage?.name ?? '管理插件'}
        onOpenChange={(open) => {
          if (!open && !busy) setManage(null);
        }}
      >
        {manage && (
          <>
            <Row title="启用插件" description={manage.id}>
              <Switch
                aria-label="启用插件"
                checked={manage.enabled}
                disabled={busy}
                onChange={(event) => {
                  const enabled = event.target.checked;
                  void perform(async () => {
                    await call('plugin_enable', { id: manage.id, enabled });
                    setManage({ ...manage, enabled });
                    notify(enabled ? '插件已启用' : '插件已停用');
                  });
                }}
              />
            </Row>
            <PermissionOptions
              options={manage.permissions}
              selected={permissions}
              change={setPermissions}
              disabled={busy}
            />
            <PluginDataControls
              id={manage.id}
              notify={notify}
              disabled={busy || !permissions.includes('storage.own')}
            />
            <div className="mobile-inline-actions">
              <Button
                variant="danger"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    if (
                      !(await confirmDialog({
                        title: '卸载插件？',
                        description: '插件数据和主页组件的位置会保留。',
                        confirmLabel: '卸载',
                      }))
                    )
                      return;
                    await call('plugin_uninstall', { id: manage.id });
                    setManage(null);
                    notify('插件已卸载');
                  })
                }
              >
                卸载
              </Button>
            </div>
          </>
        )}
        <DialogFooter>
          <Button
            variant="primary"
            busy={busy}
            onClick={() => {
              if (!manage) return;
              void perform(async () => {
                if (
                  permissions.length !== manage.grantedPermissions.length ||
                  permissions.some((permission) => !manage.grantedPermissions.includes(permission))
                ) {
                  await call('plugin_permissions', { id: manage.id, permissions });
                  notify('插件权限已更新');
                }
                setManage(null);
              });
            }}
          >
            完成
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}

const labels: Record<string, string> = {
  'storage.own': '保存自己的记录和文件（同步文件需另行确认）',
  'notifications.send': '发送通知',
  'scheduler.own': '安排自己的后台任务',
};
function PermissionOptions({
  options,
  selected,
  change,
  disabled,
}: {
  options: string[];
  selected: string[];
  change: (value: string[]) => void;
  disabled: boolean;
}) {
  return (
    <div className="permission-options">
      {options.map((permission) => (
        <Row key={permission} title={labels[permission] ?? permission}>
          <Switch
            aria-label={labels[permission] ?? permission}
            checked={selected.includes(permission)}
            disabled={disabled}
            onChange={(event) =>
              change(
                event.target.checked
                  ? [...selected, permission]
                  : selected.filter((item) => item !== permission),
              )
            }
          />
        </Row>
      ))}
    </div>
  );
}

type DataInfo = { databaseSize: number; attachmentCount: number; attachmentBytes: number };
type Cleanup = {
  candidateFiles: number;
  candidateBytes: number;
  deletedFiles: number;
  warnings: string[];
};
const size = (bytes: number) =>
  bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;

function Data({ notify }: { notify: Notify }) {
  const backups = useQuery({
    queryKey: ['mobile-data', 'backups'],
    queryFn: () => call<BackupEntry[]>('backup_list'),
  });
  const info = useQuery({ queryKey: ['mobile-data'], queryFn: () => call<DataInfo>('data_info') });
  const [busy, setBusy] = useState('');
  const [integrity, setIntegrity] = useState('');
  const [scan, setScan] = useState<Cleanup>();
  const [exportKey, setExportKey] = useState(false);
  const [passphrase, setPassphrase] = useState('');

  async function run(key: string, action: () => Promise<void>) {
    setBusy(key);
    try {
      await action();
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy('');
    }
  }

  return (
    <>
      <Group title="本地存储">
        <QueryError error={info.error} retry={info.refetch} />
        <Row
          title="数据库"
          description={info.data ? size(info.data.databaseSize) : '应用私有存储'}
        />
        <Row
          title="附件"
          description={
            info.data
              ? `${info.data.attachmentCount} 个 · ${size(info.data.attachmentBytes)}`
              : '正在读取…'
          }
        />
      </Group>
      <Group title="维护与清理">
        <Row title="数据完整性" description={integrity || '检查 SQLite 与外键。'}>
          <Button
            disabled={!!busy}
            busy={busy === 'integrity'}
            onClick={() =>
              void run('integrity', async () => {
                const result = await call<{ ok: boolean }>('data_integrity');
                setIntegrity(result.ok ? '检查通过，数据完整。' : '发现问题，请保留当前备份。');
              })
            }
          >
            检查
          </Button>
        </Row>
        <Row title="WebView 缓存" description="清理缓存文件，保留插件数据、附件和布局。">
          <Button
            disabled={!!busy}
            busy={busy === 'cache'}
            onClick={() =>
              void run('cache', async () => {
                await call('cache_clear');
                notify('缓存已清理');
              })
            }
          >
            清理
          </Button>
        </Row>
        <Row title="遗留附件" description="先扫描超过保护期且无引用的附件。">
          <Button
            disabled={!!busy}
            busy={busy === 'scan'}
            onClick={() =>
              void run('scan', async () => {
                setScan(await call<Cleanup>('attachment_cleanup', { dryRun: true }));
              })
            }
          >
            扫描
          </Button>
        </Row>
      </Group>
      <Group title="本地备份与恢复">
        <Row
          title="导出加密备份"
          description="包含数据库、附件和主页布局。插件专属文件夹需单独备份。"
        >
          <Button
            disabled={!!busy}
            busy={busy === 'export'}
            onClick={() =>
              void run('export', async () => {
                if (await call<boolean>('backup_export')) notify('加密备份已导出');
              })
            }
          >
            导出
          </Button>
        </Row>
        <Row title="恢复备份" description="恢复前保留当前数据的安全快照。">
          <Button
            disabled={!!busy}
            busy={busy === 'restore'}
            onClick={() =>
              void run('restore', async () => {
                if (!(await call<boolean>('backup_pick'))) return;
                const confirmed = await confirmDialog({
                  title: '恢复备份？',
                  description: '验证后将用备份替换当前数据，并保留恢复前的安全快照。',
                  confirmLabel: '恢复',
                });
                if (confirmed) {
                  await call('backup_restore');
                  notify('备份已恢复');
                } else await call('backup_cancel');
              })
            }
          >
            恢复
          </Button>
        </Row>
        <Row title="恢复密钥" description="在另一台设备恢复备份时使用，请与备份分开保管。">
          <Button disabled={!!busy} onClick={() => setExportKey(true)}>
            导出密钥
          </Button>
        </Row>
        <QueryError error={backups.error} retry={backups.refetch} />
        {backups.data?.map((backup) => {
          const time = new Date(backup.createdAt).toLocaleString('zh-CN');
          const scope = backup.snapshotKind
            ? `${snapshotLabel(backup.snapshotKind)} · 仅数据库`
            : '本机备份 · 数据库与附件';
          return (
            <Row key={backup.id} title={time} description={`${scope} · ${size(backup.size)}`}>
              <div className="mobile-backup-actions">
                <BackupActions
                  backup={backup}
                  disabled={!!busy}
                  restoring={busy === backup.id}
                  onRestore={() =>
                    run(backup.id, async () => {
                      await call('backup_restore', { backupId: backup.id });
                      await backups.refetch();
                      notify('备份已恢复');
                    })
                  }
                  onDeleteSnapshot={() =>
                    run('deleteSnapshot', async () => {
                      await call('backup_delete_snapshot', { backupId: backup.id });
                      await backups.refetch();
                      notify('快照已删除');
                    })
                  }
                />
              </div>
            </Row>
          );
        })}
      </Group>
      <Dialog
        open={!!scan}
        title="遗留附件扫描"
        onOpenChange={(open) => {
          if (!open && !busy) setScan(undefined);
        }}
      >
        {scan && (
          <>
            <p>
              找到 {scan.candidateFiles} 个可清理文件，共 {size(scan.candidateBytes)}。
            </p>
            {scan.warnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </>
        )}
        <DialogFooter>
          <Button disabled={!!busy} onClick={() => setScan(undefined)}>
            关闭
          </Button>
          <Button
            variant="danger"
            disabled={!scan?.candidateFiles}
            busy={busy === 'clean'}
            onClick={() =>
              void run('clean', async () => {
                const result = await call<Cleanup>('attachment_cleanup', { dryRun: false });
                setScan(undefined);
                await info.refetch();
                notify(`已清理 ${result.deletedFiles} 个文件`);
              })
            }
          >
            确认清理
          </Button>
        </DialogFooter>
      </Dialog>
      <Dialog
        open={exportKey}
        title="导出恢复密钥"
        description="可以为密钥文件设置一个恢复口令。"
        onOpenChange={(open) => {
          if (!open && !busy) {
            setExportKey(false);
            setPassphrase('');
          }
        }}
      >
        <Field label="恢复口令（可选）">
          <Input
            type="password"
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
          />
        </Field>
        <DialogFooter>
          <Button
            disabled={!!busy}
            onClick={() => {
              setExportKey(false);
              setPassphrase('');
            }}
          >
            取消
          </Button>
          <Button
            variant="primary"
            busy={busy === 'key'}
            onClick={() =>
              void run('key', async () => {
                if (await call<boolean>('recovery_export', { passphrase })) {
                  setExportKey(false);
                  setPassphrase('');
                  notify('恢复密钥已导出');
                }
              })
            }
          >
            导出
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
