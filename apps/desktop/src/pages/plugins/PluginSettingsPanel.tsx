import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Field,
  Input,
  Loading,
  QueryError,
  Select,
  SettingGroup,
  SettingRow,
  Toggle,
} from '@islune/ui';
import type { PluginSettingOption } from '@workspace/plugin-protocol';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { PluginWidget } from '../../components/DeclarativePlugin';
import type { InstalledPlugin } from './plugin-management';

type OptionValue = PluginSettingOption['default'];
type SavedOptions = Record<string, OptionValue>;

export function PluginSettingsPanel({ plugin }: { plugin: InstalledPlugin }) {
  const options = plugin.settingsOptions ?? [];
  const contributions = plugin.contributes?.settings ?? [];
  const key = ['plugin-settings-options', plugin.id];
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const query = useQuery({
    queryKey: key,
    queryFn: () => call<SavedOptions>('plugin_settings_get', { id: plugin.id }),
    enabled: options.length > 0,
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
  if (!options.length && !contributions.length)
    return <p className="muted">此插件暂未提供设置项。</p>;
  return (
    <>
      {options.length > 0 && (
        <SettingGroup title="插件选项" padded>
          <QueryError error={query.error} retry={query.refetch} />
          {query.isPending && <Loading />}
          {query.data &&
            options.map((option) => (
              <PluginSettingField
                key={option.key}
                option={option}
                value={query.data[option.key] ?? option.default}
                disabled={save.isPending}
                save={(value) =>
                  save.mutateAsync({ key: option.key, value }).then(
                    () => true,
                    () => false,
                  )
                }
              />
            ))}
        </SettingGroup>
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
  option: PluginSettingOption;
  value: OptionValue;
  disabled: boolean;
  save: (value: OptionValue) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => {
    setDraft(String(value));
  }, [value]);
  function commit() {
    const next = option.type === 'number' ? Number(draft) : draft;
    if (option.type === 'number' && (!draft.trim() || !Number.isFinite(next))) {
      setDraft(String(value));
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
        <Toggle checked={value === true} disabled={disabled} onChange={save} />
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
            step={option.type === 'number' ? 'any' : undefined}
            disabled={disabled}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
            }}
          />
        )}
      </Field>
    </div>
  );
}
