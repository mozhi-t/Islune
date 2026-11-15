import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Field,
  Button,
  Input,
  Loading,
  QueryError,
  Select,
  SettingGroup,
  SettingRow,
  Toggle,
} from '@islune/ui';
import { isTauri } from '@tauri-apps/api/core';
import type { PluginValueOption, PluginActionOption } from '@workspace/plugin-protocol';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { PluginWidget } from '../../components/DeclarativePlugin';
import { pluginOptionsKey, type InstalledPlugin } from './plugin-management';

type OptionValue = PluginValueOption['default'];
type SavedOptions = Record<string, OptionValue>;

export function PluginSettingsPanel({
  plugin,
  renderAction,
  confirmChange,
}: {
  plugin: InstalledPlugin;
  renderAction?: (option: PluginActionOption) => ReactNode;
  confirmChange?: (key: string, value: OptionValue, previous: SavedOptions) => Promise<boolean>;
}) {
  const legacy = plugin.settingsOptions ?? [];
  const groups =
    plugin.settings?.groups ??
    (legacy.length
      ? [
          {
            id: 'legacy',
            title: '插件选项',
            description: undefined,
            options: legacy,
          },
        ]
      : []);
  const hasValues = groups.some((group) => group.options.some((item) => item.type !== 'action'));
  const native = isTauri();
  const contributions = plugin.contributes?.settings ?? [];
  const key = pluginOptionsKey(plugin.id);
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const query = useQuery({
    queryKey: key,
    queryFn: () => call<SavedOptions>('plugin_settings_get', { id: plugin.id }),
    enabled: native && hasValues,
  });
  const save = useMutation({
    mutationFn: ({ key, value }: { key: string; value: OptionValue }) =>
      call<SavedOptions>('plugin_setting_set', { id: plugin.id, key, value }),
    onSuccess: (values) => {
      client.setQueryData(key, values);
      void client.invalidateQueries({ queryKey: ['plugin-widget', plugin.id] });
    },
    onError: (error) => {
      notify(error.message, 'error');
    },
  });
  if (!groups.length && !contributions.length)
    return <p className="muted">此插件暂未提供设置项。</p>;
  return (
    <>
      <QueryError error={query.error} retry={query.refetch} />
      {native && hasValues && query.isPending ? (
        <Loading />
      ) : (
        groups.map((group) => (
          <SettingGroup key={group.id} title={group.title} description={group.description} padded>
            {group.options.map((option) =>
              option.type === 'action' ? (
                <SettingRow key={option.key} title={option.label} description={option.description}>
                  {renderAction?.(option) ?? (
                    <Button disabled aria-label={option.label}>
                      打开
                    </Button>
                  )}
                </SettingRow>
              ) : (
                <PluginSettingField
                  key={option.key}
                  option={option}
                  value={query.data?.[option.key] ?? option.default}
                  disabled={!native || save.isPending || query.isError}
                  save={async (value) => {
                    try {
                      if (
                        confirmChange &&
                        !(await confirmChange(option.key, value, query.data ?? {}))
                      )
                        return false;
                    } catch (error) {
                      notify((error as Error).message, 'error');
                      return false;
                    }
                    return save.mutateAsync({ key: option.key, value }).then(
                      () => true,
                      () => false,
                    );
                  }}
                />
              ),
            )}
          </SettingGroup>
        ))
      )}
      {contributions.length > 0 &&
        (plugin.enabled ? (
          contributions.map((entry) => (
            <SettingGroup key={entry.id} title={entry.name} description={entry.description} padded>
              <PluginWidget pluginId={plugin.id} entrypoint={entry.entrypoint} />
            </SettingGroup>
          ))
        ) : (
          <p className="muted">启用插件后即可使用其自定义设置。</p>
        ))}
    </>
  );
}

function PluginSettingField({
  option,
  value,
  disabled,
  save,
}: {
  option: PluginValueOption;
  value: OptionValue;
  disabled: boolean;
  save: (value: OptionValue) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(String(value));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setDraft(String(value));
  }, [value]);
  function commit() {
    const next = option.type === 'number' ? Number(draft) : draft;
    if (
      option.type === 'number' &&
      (!draft.trim() ||
        typeof next !== 'number' ||
        !Number.isFinite(next) ||
        (option.integer && !Number.isSafeInteger(next)) ||
        next < (option.min ?? -Infinity) ||
        next > (option.max ?? Infinity))
    ) {
      setInvalid(true);
      return;
    }
    if (next !== value)
      void save(next).then((ok) => {
        if (!ok) setDraft(String(value));
      });
  }
  if (option.type === 'boolean') {
    return (
      <SettingRow title={option.label} description={option.description}>
        <Toggle
          aria-label={option.label}
          checked={value === true}
          disabled={disabled}
          onChange={save}
        />
      </SettingRow>
    );
  }
  return (
    <div className="plugin-option-field">
      <Field label={option.label} hint={option.description}>
        {option.type === 'select' ? (
          <Select
            value={String(value)}
            disabled={disabled}
            onChange={(event) => void save(event.target.value)}
          >
            {option.choices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </Select>
        ) : (
          <Input
            type={option.type}
            value={draft}
            maxLength={option.type === 'text' ? 1000 : undefined}
            min={option.type === 'number' ? option.min : undefined}
            max={option.type === 'number' ? option.max : undefined}
            step={option.type === 'number' ? (option.integer ? 1 : 'any') : undefined}
            aria-invalid={invalid || undefined}
            disabled={disabled}
            onChange={(event) => {
              setInvalid(false);
              setDraft(event.target.value);
            }}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        )}
      </Field>
      {invalid && <p role="alert">请输入范围内的有效数值。</p>}
    </div>
  );
}
