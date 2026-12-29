import { Checkbox, SearchField } from '@islune/ui';
import { useEffect, useId, useRef } from 'react';
import { pluginIcon, useRegisteredIcons } from '../../plugin-system/registry';
import type { InstalledPlugin } from './plugin-management';

const permissionNames: Record<string, [string, string]> = {
  'files.select': ['选择文件', '通过系统文件选择器导入或导出用户选中的文件'],
  'clipboard.image': ['读取剪贴板图片', '允许导入剪贴板中的图片'],
  'links.open': ['打开网址', '允许在浏览器中打开外部链接'],
  'storage.own': ['保存自身数据', '访问插件自己的记录、设置和专属数据文件夹。同步文件需另行确认'],
  'notifications.send': ['发送通知', '向通知中心和系统发送提醒'],
  'resources.read': ['读取共享资源', '通过授权的资源接口读取其他插件内容'],
  'resources.write': ['修改共享资源', '通过授权的资源接口创建或更新其他插件内容'],
  'events.publish': ['发布事件', '向应用中的其他功能发送事件'],
  'events.subscribe': ['接收事件', '响应应用中的相关事件'],
  'scheduler.own': ['后台定时任务', '安排这个插件自己的定时操作'],
};
export function PluginIcon({
  plugin,
}: {
  plugin: { id?: string; manifest?: unknown; contributes?: unknown };
}) {
  const active = useRegisteredIcons();
  const Icon = pluginIcon(plugin, plugin.manifest ? active : undefined);
  return (
    <div className="plugin-icon">
      <Icon size={22} />
    </div>
  );
}
export function PermissionChoices({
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
  const id = useId();
  return (
    <div className="plugin-permissions">
      {requested.length ? (
        requested.map((permission, index) => {
          const [label, description] = permissionNames[permission] ?? [
            permission,
            '此插件声明的访问能力',
          ];
          const descriptionId = `${id}-${index}`;
          return (
            <Checkbox
              className="plugin-permission"
              key={permission}
              aria-label={label}
              aria-describedby={descriptionId}
              checked={selected.includes(permission)}
              disabled={disabled}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...selected, permission]
                    : selected.filter((p) => p !== permission),
                )
              }
            >
              <strong>{label}</strong>
              <small id={descriptionId}>{description}</small>
            </Checkbox>
          );
        })
      ) : (
        <p className="muted">这个插件没有请求额外权限。</p>
      )}
    </div>
  );
}

export function PluginSearch({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // A WebView can keep its active input when the native window loses focus.
    const blurSearch = () => {
      if (input.current === document.activeElement) input.current?.blur();
    };
    window.addEventListener('blur', blurSearch);
    return () => window.removeEventListener('blur', blurSearch);
  }, []);

  return (
    <SearchField
      className="plugin-search-field"
      aria-label={label}
      value={value}
      onChange={onChange}
    >
      <SearchField.Group>
        <SearchField.SearchIcon />
        <SearchField.Input ref={input} placeholder={label + '…'} />
        <SearchField.ClearButton aria-label="清空搜索" />
      </SearchField.Group>
    </SearchField>
  );
}

export function PluginIdentity({
  plugin,
}: {
  plugin: Pick<
    InstalledPlugin,
    'id' | 'name' | 'version' | 'author' | 'description' | 'managed' | 'manifest' | 'contributes'
  >;
}) {
  return (
    <div className="plugin-identity">
      <PluginIcon plugin={plugin} />
      <div className="plugin-identity-text">
        <div className="plugin-identity-title">
          <strong>{plugin.name}</strong>
          <small>
            v{plugin.version}
            <span className="plugin-origin-badge" data-managed={plugin.managed === true}>
              {plugin.managed ? '目录' : '本地'}
            </span>
            {plugin.author ? ' · ' + plugin.author : ''}
          </small>
        </div>
        {plugin.description && <p>{plugin.description}</p>}
      </div>
    </div>
  );
}
