import { Checkbox, SearchField, SettingRow, Toggle } from '@islune/ui';
import { useEffect, useId, useRef } from 'react';
import { pluginIcon, useRegisteredIcons } from '../../plugin-system/registry';
import type { InstalledPlugin } from './plugin-management';

import { permissionNames } from './permissions';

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
  mobile,
}: {
  requested: string[];
  selected: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
  mobile?: boolean;
}) {
  const id = useId();
  return (
    <div className={mobile ? 'permission-options' : 'plugin-permissions'}>
      {requested.length ? (
        requested.map((permission, index) => {
          const [label, description] = permissionNames[permission] ?? [
            permission,
            '此插件声明的访问能力',
          ];
          const descriptionId = `${id}-${index}`;
          const checked = selected.includes(permission);
          const toggle = (next: boolean) =>
            onChange(next ? [...selected, permission] : selected.filter((p) => p !== permission));
          if (mobile) {
            return (
              <SettingRow
                key={permission}
                title={label}
                description={<span id={descriptionId}>{description}</span>}
              >
                <Toggle
                  aria-describedby={descriptionId}
                  checked={checked}
                  disabled={disabled}
                  onChange={toggle}
                />
              </SettingRow>
            );
          }
          return (
            <Checkbox
              className="plugin-permission"
              key={permission}
              aria-label={label}
              aria-describedby={descriptionId}
              checked={checked}
              disabled={disabled}
              onChange={(e) => toggle(e.target.checked)}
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
