import { toast } from '../../services/feedback';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { Badge, Select, SettingGroup, SettingRow, Toggle } from '@islune/ui';
import { useNavigation } from '../../plugin-system/registry';
import { call } from '../../services/core';
import {
  closeMode,
  generalPreferencesKey,
  setGeneralPreference,
  startupPage,
  useGeneralPreferences,
  type CloseMode,
} from '../../services/general-preferences';

interface RenderingStatus {
  supported: boolean;
  enabled: boolean;
  active: boolean;
}

const autostartKey = ['desktop-autostart'];
const renderingKey = ['desktop-rendering'];
let restartNotice: string | undefined;

export function GeneralSettings() {
  const navigation = useNavigation();
  const client = useQueryClient();
  const general = useGeneralPreferences();
  const autostart = useQuery({
    queryKey: autostartKey,
    queryFn: () => call<boolean>('plugin:autostart|is_enabled'),
    enabled: isTauri(),
  });
  const rendering = useQuery({
    queryKey: renderingKey,
    queryFn: () => call<RenderingStatus>('rendering_status'),
    enabled: isTauri(),
  });
  const reportError = (error: Error) => toast.danger(error.message);
  const update = useMutation({
    mutationFn: setGeneralPreference,
    onSuccess: (preferences) => client.setQueryData(generalPreferencesKey, preferences),
    onError: reportError,
  });
  const updateAutostart = useMutation({
    mutationFn: (enabled: boolean) =>
      call(enabled ? 'plugin:autostart|enable' : 'plugin:autostart|disable'),
    onSettled: () => client.invalidateQueries({ queryKey: autostartKey }),
    onError: reportError,
  });
  const updateRendering = useMutation({
    mutationFn: (enabled: boolean) =>
      call<RenderingStatus>('rendering_preference_set', { enabled }),
    onSuccess: (status) => {
      client.setQueryData(renderingKey, status);
      if (status.enabled !== status.active && !restartNotice) {
        const id = toast.info('请重启 Islune 以应用 GPU 硬件加速设置', {
          onClose: () => {
            if (restartNotice === id) restartNotice = undefined;
          },
        });
        restartNotice = id;
      } else if (status.enabled === status.active && restartNotice) {
        const previous = restartNotice;
        restartNotice = undefined;
        toast.close(previous);
      }
    },
    onError: reportError,
  });

  const prefs = general.data;
  const disabled = !general.isSuccess || update.isPending;
  const configuredPage = startupPage(prefs);
  const selectedPage =
    configuredPage === 'last' || navigation.some(({ path }) => path === configuredPage)
      ? configuredPage
      : '/';
  const gpu = rendering.data;
  const renderingHint =
    gpu?.supported === false
      ? '仅适用于 Windows 桌面版'
      : gpu && gpu.enabled !== gpu.active
        ? '待重启生效'
        : '更改后需重启 Islune';
  return (
    <>
      <SettingGroup title="语言与地区">
        <SettingRow id="setting-language" title="界面语言" description="当前提供简体中文界面">
          <Badge color="gray">简体中文</Badge>
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="启动与退出">
        <SettingRow id="setting-autostart" title="开机自启" description="登录系统后自动启动 Islune">
          <Toggle
            checked={autostart.data === true}
            disabled={!autostart.isSuccess || updateAutostart.isPending}
            onChange={(enabled) => updateAutostart.mutate(enabled)}
          />
        </SettingRow>
        <SettingRow
          id="setting-restore-session"
          title="启动时打开"
          description="选择 Islune 启动后首先显示的页面"
        >
          <Select
            className="general-setting-select"
            aria-label="启动时打开"
            value={selectedPage}
            disabled={disabled}
            onChange={(event) => update.mutate({ key: 'startupPage', value: event.target.value })}
          >
            {navigation.map(({ path, title }) => (
              <option key={path} value={path}>
                {title}
              </option>
            ))}
            <option value="last">上次打开的页面</option>
          </Select>
        </SettingRow>
        <SettingRow
          id="setting-close-to-tray"
          title="关闭 Islune 的方式"
          description="设置点击主窗口关闭按钮时执行的操作"
        >
          <Select
            className="general-setting-select"
            aria-label="关闭 Islune 的方式"
            value={closeMode(prefs)}
            disabled={disabled}
            onChange={(event) =>
              update.mutate({ key: 'closeMode', value: event.target.value as CloseMode })
            }
          >
            <option value="ask">每次都询问</option>
            <option value="exit">直接关闭</option>
            <option value="tray">隐藏到托盘</option>
          </Select>
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="窗口">
        <SettingRow
          id="setting-remember-window-size"
          title="记住窗口大小"
          description="下次启动时恢复主窗口的尺寸和最大化状态"
        >
          <Toggle
            checked={prefs?.rememberWindowSize !== false}
            disabled={disabled}
            onChange={(value) => update.mutate({ key: 'rememberWindowSize', value })}
          />
        </SettingRow>
        <SettingRow
          id="setting-remember-window-position"
          title="记住窗口位置"
          description="下次启动时恢复主窗口上次所在的位置"
        >
          <Toggle
            checked={!!prefs?.rememberWindowPosition}
            disabled={disabled}
            onChange={(value) => update.mutate({ key: 'rememberWindowPosition', value })}
          />
        </SettingRow>
        <SettingRow
          id="setting-always-on-top"
          title="窗口置顶"
          description="让主窗口保持在其他普通窗口上方"
        >
          <Toggle
            checked={!!prefs?.alwaysOnTop}
            disabled={disabled}
            onChange={(value) => update.mutate({ key: 'alwaysOnTop', value })}
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup title="性能">
        <SettingRow
          id="setting-preload-plugins"
          title="预加载插件数据"
          description={
            <span id="preload-plugins-description">
              预读插件数据并在后台更新主页小组件。打开更快，但可能占用更多内存。
            </span>
          }
        >
          <Toggle
            aria-describedby="preload-plugins-description"
            checked={prefs?.preloadPlugins === true}
            disabled={disabled}
            onChange={(value) => update.mutate({ key: 'preloadPlugins', value })}
          />
        </SettingRow>
        <SettingRow
          id="setting-retain-plugin-pages"
          title="保留插件页面"
          description={
            <span id="retain-plugin-pages-description">
              前后台合计最多保留 5 个插件，切走 10 分钟未打开会释放。
            </span>
          }
        >
          <Toggle
            aria-describedby="retain-plugin-pages-description"
            checked={prefs?.retainPluginPages === true}
            disabled={disabled}
            onChange={(value) => update.mutate({ key: 'retainPluginPages', value })}
          />
        </SettingRow>
        <SettingRow
          id="setting-gpu-acceleration"
          title="启用 GPU 硬件加速渲染"
          description={`使用显卡加速界面绘制。${renderingHint}`}
        >
          <Toggle
            checked={gpu?.enabled ?? true}
            disabled={!gpu?.supported || updateRendering.isPending}
            onChange={(enabled) => updateRendering.mutate(enabled)}
          />
        </SettingRow>
      </SettingGroup>
    </>
  );
}
