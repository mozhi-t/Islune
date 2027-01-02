import { Badge, Button, Select, SettingGroup, SettingRow, Toggle } from '@islune/ui';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { settingCopy } from './setting-copy';

export function LanguageSettings() {
  return (
    <SettingGroup title="语言与地区">
      <SettingRow id="setting-language" {...settingCopy.language}>
        <Badge color="gray">简体中文</Badge>
      </SettingRow>
    </SettingGroup>
  );
}

type Page = { path: string; title: string };

export function StartupPageSetting({
  pages,
  value,
  disabled,
  change,
}: {
  pages: Page[];
  value: string;
  disabled: boolean;
  change: (page: string) => void;
}) {
  return (
    <SettingRow id="setting-restore-session" {...settingCopy.startup}>
      <Select
        className="general-setting-select"
        aria-label={settingCopy.startup.title}
        disabled={disabled}
        value={value}
        onChange={(event) => change(event.target.value)}
      >
        {pages.map(({ path, title }) => (
          <option key={path} value={path}>
            {title}
          </option>
        ))}
        <option value="last">上次打开的页面</option>
      </Select>
    </SettingRow>
  );
}

export function PluginPageCacheSetting({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <SettingRow
      id="setting-retain-plugin-pages"
      title={settingCopy.pageCache.title}
      description={
        <span id="retain-plugin-pages-description">{settingCopy.pageCache.description}</span>
      }
    >
      <Toggle
        aria-describedby="retain-plugin-pages-description"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
    </SettingRow>
  );
}

export function NavigationSettings({
  pages,
  hidden,
  disabled,
  reordering,
  onVisibilityChange,
  onMove,
}: {
  pages: Page[];
  hidden: readonly string[];
  disabled?: boolean;
  reordering?: boolean;
  onVisibilityChange: (paths: string[]) => void;
  onMove: (index: number, step: -1 | 1) => void;
}) {
  return (
    <>
      <SettingGroup
        id="setting-navigation"
        title="导航入口"
        description="隐藏入口不会删除插件或数据"
      >
        {!pages.length && <p className="muted">启用带页面的插件后即可管理入口。</p>}
        {pages.map(({ path, title }) => (
          <SettingRow
            key={path}
            id={'setting-show-' + path.replace(/^\//, '')}
            title={'显示' + title}
          >
            <Toggle
              checked={!hidden.includes(path)}
              disabled={disabled}
              onChange={(show) =>
                onVisibilityChange(
                  show ? hidden.filter((value) => value !== path) : [...hidden, path],
                )
              }
            />
          </SettingRow>
        ))}
      </SettingGroup>
      <SettingGroup id="setting-order" title="排列顺序">
        {!pages.length && <p className="muted">启用带页面的插件后即可调整顺序。</p>}
        {pages.map(({ path, title }, index) => (
          <SettingRow key={path} id={'setting-order-' + path.replace(/^\//, '')} title={title}>
            <div className="settings-reorder-actions">
              <Button
                variant="outline"
                isIconOnly
                aria-label={'上移' + title}
                title={'上移' + title}
                disabled={!!reordering || index === 0}
                onClick={() => onMove(index, -1)}
              >
                <ArrowUp size={15} />
              </Button>
              <Button
                variant="outline"
                isIconOnly
                aria-label={'下移' + title}
                title={'下移' + title}
                disabled={!!reordering || index === pages.length - 1}
                onClick={() => onMove(index, 1)}
              >
                <ArrowDown size={15} />
              </Button>
            </div>
          </SettingRow>
        ))}
      </SettingGroup>
    </>
  );
}
