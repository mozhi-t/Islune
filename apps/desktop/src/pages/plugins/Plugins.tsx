import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { open } from '@tauri-apps/plugin-dialog';
import {
  BookOpen,
  CalendarDays,
  Check,
  CircleAlert,
  Download,
  ExternalLink,
  Lightbulb,
  Package,
  Power,
  Search,
  Settings2,
  Shapes,
  ShieldCheck,
  Timer,
  Trash2,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import { Badge, Button, Dialog, Empty, Input } from '@islune/ui';
import { PageHeader } from '../../components/PageHeader';
import { Loading, QueryError } from '../../components/QueryState';
import { PluginPages, PluginSettings } from '../../components/PluginContributions';
import { call, type PluginInfo } from '../../services/core';
import { useAppStore } from '../../stores/app';
import './plugins.css';

interface Contribution {
  id: string;
  name?: string;
  title?: string;
  entrypoint?: string;
}
interface InstalledPlugin extends PluginInfo {
  official?: boolean;
  author?: string;
  dbNamespace?: string;
  grantedPermissions?: string[];
  runtimeError?: { message: string };
  entrypoints?: { ui?: string };
  contributes?: { commands?: Contribution[]; widgets?: Contribution[]; pages?: Contribution[] };
}
interface Inspection {
  manifest: InstalledPlugin;
  sha256: string;
  signature: string;
  files: number;
  expandedBytes: number;
  warnings: string[];
}
const permissionNames: Record<string, [string, string]> = {
  'storage.own': ['保存自身数据', '只访问这个插件自己的记录、设置和存储'],
  'notifications.send': ['发送通知', '向通知中心和系统发送提醒'],
  'resources.read': ['读取共享资源', '通过授权的资源接口读取其他插件内容'],
  'resources.write': ['修改共享资源', '通过授权的资源接口创建或更新其他插件内容'],
  'events.publish': ['发布事件', '向应用中的其他功能发送事件'],
  'events.subscribe': ['接收事件', '响应应用中的相关事件'],
  'scheduler.own': ['后台定时任务', '安排这个插件自己的定时操作'],
};
const tabs = [
  { id: 'installed', title: '已安装' },
  { id: 'official', title: '官方插件' },
  { id: 'discover', title: '发现' },
  { id: 'updates', title: '更新' },
] as const;
type Tab = (typeof tabs)[number]['id'];
function PluginIcon({ id }: { id: string }) {
  const Icon = id.includes('notes')
    ? BookOpen
    : id.includes('calendar')
      ? CalendarDays
      : id.includes('ideas')
        ? Lightbulb
        : id.includes('subscriptions')
          ? Wallet
          : id.includes('whiteboard')
            ? Shapes
            : id.includes('focus')
              ? Timer
              : Package;
  return (
    <div className="plugin-icon">
      <Icon size={22} />
    </div>
  );
}
function PermissionChoices({
  requested,
  selected,
  onChange,
  disabled,
}: {
  requested: string[];
  selected: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="plugin-permissions">
      {requested.length ? (
        requested.map((permission) => (
          <label className="plugin-permission" key={permission}>
            <input
              type="checkbox"
              checked={selected.includes(permission)}
              disabled={disabled}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...selected, permission]
                    : selected.filter((p) => p !== permission),
                )
              }
            />
            <span>
              <strong>{permissionNames[permission]?.[0] ?? permission}</strong>
              <small>{permissionNames[permission]?.[1] ?? '此插件声明的访问能力'}</small>
            </span>
          </label>
        ))
      ) : (
        <p className="muted">这个插件没有请求额外权限。</p>
      )}
    </div>
  );
}

export default function Plugins() {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const query = useQuery({
    queryKey: ['plugins'],
    queryFn: () => call<InstalledPlugin[]>('plugin_list'),
  });
  const [tab, setTab] = useState<Tab>('installed');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<{ path: string; result: Inspection } | null>(null);
  const [grants, setGrants] = useState<string[]>([]);
  const [unsignedAccepted, setUnsignedAccepted] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [permissionId, setPermissionId] = useState<string | null>(null);
  const [uninstallId, setUninstallId] = useState<string | null>(null);
  const [purge, setPurge] = useState(false);
  const plugins = query.data ?? [];
  const details = plugins.find((p) => p.id === detailId);
  const permissionPlugin = plugins.find((p) => p.id === permissionId);
  const uninstallPlugin = plugins.find((p) => p.id === uninstallId);
  const filtered = useMemo(
    () =>
      plugins.filter(
        (plugin) =>
          (tab !== 'official' || plugin.official || plugin.id.startsWith('official.')) &&
          `${plugin.name} ${plugin.id} ${plugin.description ?? ''}`
            .toLocaleLowerCase()
            .includes(search.toLocaleLowerCase()),
      ),
    [plugins, tab, search],
  );
  const existing = inspection && plugins.find((p) => p.id === inspection.result.manifest.id);
  async function refresh() {
    await Promise.all(
      ['plugins', 'records', 'plugin-contributions', 'plugin-widget', 'search', 'dashboard'].map(
        (key) => client.invalidateQueries({ queryKey: [key] }),
      ),
    );
  }
  async function perform(key: string, work: () => Promise<unknown>, message: string) {
    setBusy(key);
    setError(null);
    try {
      await work();
      await refresh();
      notify(message);
      return true;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '操作失败，请重试';
      setError(message);
      notify(message, 'error');
      return false;
    } finally {
      setBusy(null);
    }
  }
  async function choosePackage() {
    setBusy('inspect');
    setError(null);
    try {
      const selected = await open({
        title: '选择星序插件安装包',
        multiple: false,
        directory: false,
        filters: [{ name: 'Islune 插件', extensions: ['workspace-plugin'] }],
      });
      if (typeof selected !== 'string') return;
      const result = await call<Inspection>('plugin_inspect', { path: selected });
      const old = plugins.find((p) => p.id === result.manifest.id);
      setGrants(
        old
          ? (old.grantedPermissions ?? []).filter((p) => result.manifest.permissions?.includes(p))
          : (result.manifest.permissions ?? []).filter((p) => p === 'storage.own'),
      );
      setUnsignedAccepted(false);
      setInspection({ path: selected, result });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '无法读取插件包';
      setError(message);
      notify(message, 'error');
    } finally {
      setBusy(null);
    }
  }
  async function installPackage() {
    if (!inspection) return;
    const success = await perform(
      'install',
      () =>
        call('plugin_install', {
          path: inspection.path,
          permissions: grants,
          allowUnsigned: unsignedAccepted,
        }),
      existing ? '插件已更新' : '插件已安装',
    );
    if (success) setInspection(null);
  }
  function editPermissions(plugin: InstalledPlugin) {
    setGrants(plugin.grantedPermissions ?? plugin.permissions ?? []);
    setPermissionId(plugin.id);
    setDetailId(null);
  }
  function requestUninstall(plugin: InstalledPlugin) {
    setPurge(false);
    setUninstallId(plugin.id);
    setDetailId(null);
  }

  return (
    <div className="plugins-page">
      <PageHeader
        eyebrow="YOUR TOOLS, YOUR CHOICE"
        title="插件管理"
        description="让常用的工具，各就其位。按需要启用，数据始终留在你的设备。"
        actions={
          <Button
            variant="primary"
            onClick={() => void choosePackage()}
            busy={busy === 'inspect'}
            disabled={busy !== null}
          >
            <Upload size={15} />
            导入插件
          </Button>
        }
      />
      <div className="plugin-toolbar">
        <div className="plugin-tabs" role="tablist" aria-label="插件分类">
          {tabs.map((item) => (
            <button
              key={item.id}
              role="tab"
              aria-selected={tab === item.id}
              className={tab === item.id ? 'selected' : ''}
              onClick={() => setTab(item.id)}
            >
              {item.title}
              {item.id === 'installed' && plugins.length > 0 && <span>{plugins.length}</span>}
            </button>
          ))}
        </div>
        {(tab === 'installed' || tab === 'official') && (
          <label className="plugin-search">
            <Search size={15} />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索插件"
              aria-label="搜索插件"
            />
          </label>
        )}
      </div>
      {error && (
        <div className="plugin-message error-panel" role="alert">
          <CircleAlert size={17} />
          <span>{error}</span>
          <Button variant="ghost" aria-label="关闭错误提示" onClick={() => setError(null)}>
            <X size={14} />
          </Button>
        </div>
      )}
      <QueryError error={query.error} retry={() => query.refetch()} />
      {(tab === 'installed' || tab === 'official') &&
        (query.isPending ? (
          <Loading />
        ) : filtered.length ? (
          <div className="cards-grid">
            {filtered.map((plugin) => (
              <article className="plugin-card surface" key={plugin.id}>
                <div className="plugin-card-top">
                  <PluginIcon id={plugin.id} />
                  <Badge color={plugin.enabled ? 'green' : 'gray'}>
                    {plugin.enabled ? '已启用' : '已停用'}
                  </Badge>
                </div>
                <h2>
                  {plugin.name}
                  {(plugin.official || plugin.id.startsWith('official.')) && (
                    <ShieldCheck size={14} aria-label="官方插件" />
                  )}
                </h2>
                <div className="plugin-byline">
                  v{plugin.version}
                  <span>·</span>
                  {plugin.author ?? (plugin.id.startsWith('official.') ? 'Islune' : '本地插件')}
                </div>
                <p>{plugin.description ?? '在星序中扩展你的日常工具。'}</p>
                {plugin.runtimeError && (
                  <div className="plugin-runtime-error" role="status">
                    <CircleAlert size={13} />
                    {plugin.runtimeError.message}
                  </div>
                )}
                <footer>
                  <Button variant="ghost" onClick={() => setDetailId(plugin.id)}>
                    <Settings2 size={14} />
                    管理
                  </Button>
                  <Button
                    variant={plugin.enabled ? 'ghost' : 'default'}
                    disabled={busy !== null}
                    busy={busy === `enable-${plugin.id}`}
                    onClick={() =>
                      void perform(
                        `enable-${plugin.id}`,
                        () => call('plugin_enable', { id: plugin.id, enabled: !plugin.enabled }),
                        `${plugin.name}${plugin.enabled ? '已停用' : '已启用'}`,
                      )
                    }
                  >
                    <Power size={14} />
                    {plugin.enabled ? '停用' : '启用'}
                  </Button>
                </footer>
              </article>
            ))}
          </div>
        ) : (
          !query.error && (
            <Empty
              title={search ? '没有找到这个插件' : '这里还没有插件'}
              description={
                search ? '试试其他名称，或清空搜索。' : '可以导入本地插件包，扩展你的星序。'
              }
              action={
                search ? (
                  <Button onClick={() => setSearch('')}>清空搜索</Button>
                ) : (
                  <Button onClick={() => void choosePackage()}>导入插件</Button>
                )
              }
            />
          )
        ))}
      {tab === 'discover' && (
        <>
          <div className="plugin-discover-intro surface">
            <Package size={27} />
            <div>
              <h2>从你信任的来源，发现新工具</h2>
              <p>星序支持本地插件包。导入时会先展示来源、签名和权限，让你决定哪些能力可以开启。</p>
            </div>
          </div>
          <div className="cards-grid">
            <article className="plugin-card surface">
              <div className="plugin-card-top">
                <PluginIcon id="com.example.focus" />
                <Badge>开发示例</Badge>
              </div>
              <h2>专注计时器</h2>
              <div className="plugin-byline">Focus Timer · Islune Examples</div>
              <p>开始一段专注时间，暂停、继续并保存完成记录。可单独授权通知和后台提醒。</p>
              <div className="plugin-source-hint">
                本地构建来源
                <br />
                <code>plugins/examples/focus-timer/dist/</code>
              </div>
              <footer>
                <span className="muted">.workspace-plugin</span>
                <Button onClick={() => void choosePackage()} disabled={busy !== null}>
                  <Download size={14} />
                  选择安装包
                </Button>
              </footer>
            </article>
          </div>
        </>
      )}
      {tab === 'updates' && (
        <Empty
          title="从本地安装包更新"
          description="选择新版本插件包，即可检查版本、签名和新增权限。升级失败时会保留原有插件及数据。"
          action={
            <Button variant="primary" onClick={() => void choosePackage()} disabled={busy !== null}>
              <Upload size={15} />
              选择更新包
            </Button>
          }
        />
      )}
      <Dialog
        open={!!inspection}
        onOpenChange={(value) => {
          if (!value && busy !== 'install') setInspection(null);
        }}
        title={existing ? '更新插件' : '安装插件'}
        description="核对来源与权限后，安装到当前应用。"
      >
        {inspection && (
          <>
            <div className="plugin-install-summary">
              <PluginIcon id={inspection.result.manifest.id} />
              <div>
                <h3>{inspection.result.manifest.name}</h3>
                <p>
                  {existing ? `v${existing.version} → ` : ''}v{inspection.result.manifest.version} ·{' '}
                  {inspection.result.manifest.author ?? '未提供作者'}
                </p>
                <code>{inspection.result.manifest.id}</code>
              </div>
            </div>
            <p className="muted">{inspection.result.manifest.description}</p>
            <div
              className={`plugin-signature ${inspection.result.signature === 'unsigned' ? 'unsigned' : ''}`}
            >
              <ShieldCheck size={16} />
              <span>
                {inspection.result.signature === 'unsigned'
                  ? '此插件没有数字签名，请确认来源。'
                  : `签名验证通过 · ${inspection.result.signature.replace('verified:', '')}`}
              </span>
            </div>
            <h3 className="plugin-dialog-subtitle">允许使用的能力</h3>
            <PermissionChoices
              requested={inspection.result.manifest.permissions ?? []}
              selected={grants}
              onChange={setGrants}
              disabled={busy !== null}
            />
            {inspection.result.signature === 'unsigned' && (
              <label className="plugin-permission plugin-unsigned-confirm">
                <input
                  type="checkbox"
                  checked={unsignedAccepted}
                  disabled={busy !== null}
                  onChange={(e) => setUnsignedAccepted(e.target.checked)}
                />
                <span>我了解此插件未签名，并信任它的来源</span>
              </label>
            )}
            <details className="plugin-package-details">
              <summary>安装包详情</summary>
              <p>
                {inspection.result.files} 个文件 ·{' '}
                {(inspection.result.expandedBytes / 1024 / 1024).toFixed(1)} MiB
              </p>
              <code>SHA-256 {inspection.result.sha256}</code>
            </details>
            <div className="plugin-dialog-actions">
              <Button disabled={busy !== null} onClick={() => setInspection(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                busy={busy === 'install'}
                disabled={
                  busy !== null || (inspection.result.signature === 'unsigned' && !unsignedAccepted)
                }
                onClick={() => void installPackage()}
              >
                <Check size={15} />
                {existing ? '确认更新' : '确认安装'}
              </Button>
            </div>
          </>
        )}
      </Dialog>
      <Dialog
        open={!!details}
        onOpenChange={(value) => {
          if (!value) setDetailId(null);
        }}
        title={details?.name ?? '插件详情'}
        description="管理插件、权限与数据。"
      >
        {details && (
          <>
            <div className="plugin-install-summary">
              <PluginIcon id={details.id} />
              <div>
                <h3>{details.name}</h3>
                <p>
                  v{details.version} · {details.author ?? 'Islune'}
                </p>
                <code>{details.id}</code>
              </div>
            </div>
            <p className="muted">{details.description}</p>
            <div className="plugin-detail-row">
              <span>当前状态</span>
              <Badge color={details.enabled ? 'green' : 'gray'}>
                {details.enabled ? '已启用' : '已停用'}
              </Badge>
            </div>
            <div className="plugin-detail-row">
              <span>已授予的能力</span>
              <span>
                {(details.grantedPermissions ?? details.permissions ?? []).length} /{' '}
                {details.permissions?.length ?? 0}
              </span>
              <Button variant="ghost" onClick={() => editPermissions(details)}>
                管理权限
              </Button>
            </div>
            <div className="plugin-detail-row">
              <span>数据存储</span>
              <span className="muted">统一保存在本机，停用后继续保留</span>
            </div>
            {details.runtimeError && (
              <p className="error-panel" role="alert">
                {details.runtimeError.message}
              </p>
            )}
            {!details.official && details.enabled && (
              <>
                <PluginPages pluginId={details.id} />
                <PluginSettings pluginId={details.id} />
              </>
            )}
            {!details.official && details.contributes?.commands?.length ? (
              <div className="plugin-command-list">
                <h3 className="plugin-dialog-subtitle">插件命令</h3>
                {details.contributes.commands.map((command) => (
                  <Button
                    key={command.id}
                    disabled={!details.enabled || busy !== null || !command.entrypoint}
                    onClick={() =>
                      void perform(
                        `command-${command.id}`,
                        () =>
                          call('plugin_invoke', {
                            id: details.id,
                            entrypoint: command.entrypoint,
                            payload: null,
                          }),
                        '命令已执行',
                      )
                    }
                  >
                    {command.name ?? command.title ?? command.id}
                  </Button>
                ))}
              </div>
            ) : null}
            <div className="plugin-dialog-actions">
              {!details.official && !details.id.startsWith('official.') && (
                <Button variant="danger" onClick={() => requestUninstall(details)}>
                  <Trash2 size={14} />
                  卸载
                </Button>
              )}
              {details.entrypoints?.ui && (
                <Button
                  disabled={!details.enabled || busy !== null}
                  onClick={() =>
                    void perform(
                      'open-page',
                      () => call('plugin_open_page', { id: details.id }),
                      '插件页面已打开',
                    )
                  }
                >
                  <ExternalLink size={14} />
                  打开页面
                </Button>
              )}
              <Button onClick={() => setDetailId(null)}>完成</Button>
            </div>
          </>
        )}
      </Dialog>
      <Dialog
        open={!!permissionPlugin}
        onOpenChange={(value) => {
          if (!value && busy !== 'permissions') setPermissionId(null);
        }}
        title="插件权限"
        description={
          permissionPlugin ? `选择 ${permissionPlugin.name} 可以使用的能力。撤销后立即生效。` : ''
        }
      >
        {permissionPlugin && (
          <>
            <PermissionChoices
              requested={permissionPlugin.permissions ?? []}
              selected={grants}
              onChange={setGrants}
              disabled={busy !== null}
            />
            <div className="plugin-dialog-actions">
              <Button disabled={busy !== null} onClick={() => setPermissionId(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                busy={busy === 'permissions'}
                disabled={busy !== null}
                onClick={() =>
                  void perform(
                    'permissions',
                    () =>
                      call('plugin_permissions', { id: permissionPlugin.id, permissions: grants }),
                    '权限已更新',
                  ).then((ok) => {
                    if (ok) setPermissionId(null);
                  })
                }
              >
                保存权限
              </Button>
            </div>
          </>
        )}
      </Dialog>
      <Dialog
        open={!!uninstallPlugin}
        onOpenChange={(value) => {
          if (!value && busy !== 'uninstall') setUninstallId(null);
        }}
        title={`卸载${uninstallPlugin?.name ?? '插件'}`}
        description="插件会从应用中移除。默认保留它的数据，以便重新安装后继续使用。"
      >
        {uninstallPlugin && (
          <>
            <label className="plugin-permission">
              <input
                type="checkbox"
                checked={purge}
                disabled={busy !== null}
                onChange={(e) => setPurge(e.target.checked)}
              />
              <span>
                <strong>同时清除这个插件的数据</strong>
                <small>仅在确定不再需要这些记录时勾选。</small>
              </span>
            </label>
            <div className="plugin-dialog-actions">
              <Button disabled={busy !== null} onClick={() => setUninstallId(null)}>
                取消
              </Button>
              <Button
                variant="danger"
                busy={busy === 'uninstall'}
                disabled={busy !== null}
                onClick={() =>
                  void perform(
                    'uninstall',
                    () => call('plugin_uninstall', { id: uninstallPlugin.id, purge }),
                    purge ? '插件及其数据已清除' : '插件已卸载，数据已保留',
                  ).then((ok) => {
                    if (ok) setUninstallId(null);
                  })
                }
              >
                确认卸载
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </div>
  );
}
