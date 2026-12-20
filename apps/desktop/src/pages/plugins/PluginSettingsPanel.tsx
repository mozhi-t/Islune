import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import {
  Button,
  Input,
  PageLoading,
  Select,
  SettingGroup,
  SettingRow,
  Sheet,
  Toggle,
} from '@islune/ui';
import type { PluginActionOption, PluginValueOption } from '@islune/plugin-protocol';
import { NumberStepper } from '../../components/NumberStepper';
import { call } from '../../services/core';
import { PluginWidget } from '../../components/DeclarativePlugin';
import { useAppStore } from '../../stores/app';
import { pluginOptionsQuery, type InstalledPlugin } from './plugin-management';
import { confirmPluginSettingsSave, PluginCollection } from './PluginSettingsActions';

type OptionValue = PluginValueOption['default'];
type SavedOptions = Record<string, OptionValue>;
type DraftValue = string | boolean;

const minimumLoadingTime = 360;

export interface PluginSettingsSheetProps {
  plugin: InstalledPlugin;
  title: string;
  open: boolean;
  onClose: () => void;
  onExited: () => void;
}

function optionValue(option: PluginValueOption, value: DraftValue): OptionValue | undefined {
  if (option.type !== 'number') return value;
  const number = Number(value);
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    !Number.isFinite(number) ||
    (option.integer && !Number.isSafeInteger(number)) ||
    number < (option.min ?? -Infinity) ||
    number > (option.max ?? Infinity)
  )
    return undefined;
  return number;
}

export function PluginSettingsPanel({
  plugin,
  title,
  open,
  onClose,
  onExited,
}: PluginSettingsSheetProps) {
  const legacy = plugin.settingsOptions ?? [];
  const groups =
    plugin.settings?.groups ??
    (legacy.length
      ? [{ id: 'legacy', title: '插件选项', description: undefined, options: legacy }]
      : []);
  const options = groups.flatMap((group) =>
    group.options.filter((option) => option.type !== 'action'),
  );
  const hasValues = options.length > 0;
  const native = isTauri();
  const contributions = plugin.contributes?.settings ?? [];
  const queryOptions = pluginOptionsQuery(plugin.id);
  const queryKey = queryOptions.queryKey;
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const [entered, setEntered] = useState(false);
  const [readStarted, setReadStarted] = useState(false);
  const [loadingArea, setLoadingArea] = useState<HTMLDivElement | null>(null);
  const needsRead = native && hasValues;
  const query = useQuery({
    ...queryOptions,
    enabled: open && needsRead && readStarted,
  });
  const [minimumLoadingElapsed, setMinimumLoadingElapsed] = useState(query.data !== undefined);
  const [draft, setDraft] = useState(new Map<string, DraftValue>());
  const [saved, setSaved] = useState<SavedOptions>();
  const [showErrors, setShowErrors] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [runningAction, setRunningAction] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [collection, setCollection] = useState<PluginActionOption>();
  const saveLock = useRef(false);
  const readFailureReported = useRef(false);
  const persisted = saved ?? query.data;
  const baseline: SavedOptions = {};
  const changes: SavedOptions = {};
  const invalid = new Set<string>();
  for (const option of options) {
    const value =
      persisted && Object.hasOwn(persisted, option.key) ? persisted[option.key] : option.default;
    baseline[option.key] = value;
    const field = draft.get(option.key);
    if (field === undefined) continue;
    const next = optionValue(option, field);
    if (next === undefined) invalid.add(option.key);
    else if (next !== value) changes[option.key] = next;
  }
  const dirty = invalid.size > 0 || Object.keys(changes).length > 0;
  const ready = native && persisted !== undefined;
  const loading = needsRead && (!readStarted || !ready);
  const showLoading = needsRead && (!entered || loading || !minimumLoadingElapsed);

  useEffect(() => {
    if (!open || !loadingArea || readStarted) return;
    let frame = 0;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry || entry.intersectionRatio < 0.5) return;
        observer.disconnect();
        frame = requestAnimationFrame(() => setReadStarted(true));
      },
      { threshold: 0.5 },
    );
    observer.observe(loadingArea);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [loadingArea, open, readStarted]);

  useEffect(() => {
    if (!open || !readStarted || minimumLoadingElapsed) return;
    // Fast reads otherwise remove the indicator before the staggered pieces can enter.
    const timer = window.setTimeout(() => setMinimumLoadingElapsed(true), minimumLoadingTime);
    return () => window.clearTimeout(timer);
  }, [minimumLoadingElapsed, open, readStarted]);

  useEffect(() => {
    if (
      !open ||
      !loading ||
      !query.isError ||
      !query.isFetchedAfterMount ||
      readFailureReported.current
    )
      return;
    readFailureReported.current = true;
    notify(`无法打开${plugin.name}的设置，请重试。`, 'error');
    onClose();
  }, [loading, notify, onClose, open, plugin.name, query.isError, query.isFetchedAfterMount]);

  function update(key: string, value: DraftValue) {
    setDraft((previous) => new Map(previous).set(key, value));
    setSaveError(undefined);
  }

  function resetOptions(prefix: string) {
    setSaveError(undefined);
    setDraft((previous) => {
      const next = new Map(previous);
      for (const option of options) {
        if (option.key.startsWith(prefix))
          next.set(
            option.key,
            typeof option.default === 'boolean' ? option.default : String(option.default),
          );
      }
      return next;
    });
  }

  function close() {
    if (saveLock.current) return;
    onClose();
  }

  async function save() {
    if (!ready || !dirty || saveLock.current) return;
    if (invalid.size) {
      setShowErrors(true);
      return;
    }
    saveLock.current = true;
    setSaving(true);
    setSaveError(undefined);
    try {
      if (!(await confirmPluginSettingsSave(plugin, baseline, { ...baseline, ...changes }))) return;
      const values = await call<SavedOptions>('plugin_settings_save', { id: plugin.id, changes });
      await client.cancelQueries({ queryKey, exact: true });
      setSaved(values);
      setDraft(new Map());
      setShowErrors(false);
      client.setQueryData(queryKey, values);
      void client.invalidateQueries({ queryKey: ['plugin-widget', plugin.id] });
    } catch (error) {
      setSaveError((error as Error).message);
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  async function runAction(entrypoint: string) {
    if (runningAction || dirty || saving || !plugin.entrypoints?.actions?.includes(entrypoint))
      return;
    setRunningAction(entrypoint);
    try {
      await call('plugin_invoke', { id: plugin.id, entrypoint, payload: {} });
      setSaved(undefined);
      setDraft(new Map());
      await client.invalidateQueries({ queryKey });
      void client.invalidateQueries({ queryKey: ['plugin-widget', plugin.id] });
      notify('操作已完成', 'success');
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setRunningAction(undefined);
    }
  }

  function renderAction(option: PluginActionOption) {
    if (option.action.startsWith('invoke.')) {
      const entrypoint = option.action.slice('invoke.'.length);
      if (!plugin.entrypoints?.actions?.includes(entrypoint)) return null;
      return (
        <Button
          variant="outline"
          busy={runningAction === entrypoint}
          disabled={!native || !plugin.enabled || dirty || saving || !!runningAction}
          title={dirty ? '请先保存设置' : option.label}
          onClick={() => void runAction(entrypoint)}
        >
          执行
        </Button>
      );
    }
    if (option.action.startsWith('collection.')) {
      return (
        <Button
          variant="outline"
          disabled={!native || !plugin.enabled}
          onClick={() => setCollection(option)}
        >
          管理
        </Button>
      );
    }
    const resetPrefix = option.action.startsWith('reset.')
      ? option.action.slice('reset.'.length) + '.'
      : undefined;
    if (resetPrefix) {
      return (
        <Button variant="outline" disabled={!ready} onClick={() => resetOptions(resetPrefix)}>
          恢复
        </Button>
      );
    }
    return null;
  }

  return (
    <Sheet
      closeButtonVariant="outline"
      placement="right"
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      onAnimationEnd={(next) => {
        if (next) setEntered(true);
        else onExited();
      }}
      title={collection?.label ?? title}
      className="plugin-settings-sheet"
      footer={
        hasValues &&
        !collection && (
          <>
            <span className="plugin-settings-save-status" role="status" data-error={!!saveError}>
              {saveError ??
                (showErrors && invalid.size
                  ? '请检查标记的设置项'
                  : saved && !dirty
                    ? '已保存'
                    : '')}
            </span>
            <Button variant="outline" disabled={saving} onClick={close}>
              {dirty ? '取消' : '关闭'}
            </Button>
            <Button
              variant="outline"
              outlineTone="accent"
              busy={saving}
              disabled={showLoading || !ready || !dirty}
              onClick={() => void save()}
            >
              保存
            </Button>
          </>
        )
      }
    >
      {showLoading && (
        <div ref={setLoadingArea} className="plugin-settings-loading">
          {readStarted && <PageLoading size={64} label="正在加载设置" />}
        </div>
      )}
      <div className="plugin-settings-fields" data-loading={showLoading}>
        {showLoading ? null : collection ? (
          <PluginCollection
            pluginId={plugin.id}
            name={collection.action.slice('collection.'.length)}
            title={collection.label}
            onBack={() => setCollection(undefined)}
          />
        ) : (
          <div inert={saving || !!runningAction} aria-busy={saving || !!runningAction}>
            {!groups.length && !contributions.length && (
              <p className="muted">此插件暂未提供设置项。</p>
            )}
            {groups.map((group) => (
              <SettingGroup key={group.id} title={group.title} description={group.description}>
                {group.options.map((option) => {
                  if (option.type === 'action') {
                    const action = renderAction(option);
                    return (
                      action && (
                        <SettingRow
                          key={option.key}
                          title={option.label}
                          description={option.description}
                        >
                          {action}
                        </SettingRow>
                      )
                    );
                  }
                  return (
                    <PluginSettingField
                      key={option.key}
                      option={option}
                      value={draft.get(option.key) ?? baseline[option.key]}
                      disabled={!ready}
                      invalid={showErrors && invalid.has(option.key)}
                      change={(value) => update(option.key, value)}
                    />
                  );
                })}
              </SettingGroup>
            ))}
            {contributions.length > 0 &&
              (plugin.enabled ? (
                contributions.map((entry) => (
                  <SettingGroup
                    key={entry.id}
                    title={entry.name}
                    description={entry.description}
                    padded
                  >
                    <PluginWidget pluginId={plugin.id} entrypoint={entry.entrypoint} />
                  </SettingGroup>
                ))
              ) : (
                <p className="muted">启用插件后即可使用其自定义设置。</p>
              ))}
          </div>
        )}
      </div>
    </Sheet>
  );
}

function PluginSettingField({
  option,
  value,
  disabled,
  invalid,
  change,
}: {
  option: PluginValueOption;
  value: OptionValue;
  disabled: boolean;
  invalid: boolean;
  change: (value: DraftValue) => void;
}) {
  return (
    <SettingRow title={option.label} description={option.description}>
      {option.type === 'boolean' ? (
        <Toggle
          aria-label={option.label}
          checked={value === true}
          disabled={disabled}
          onChange={change}
        />
      ) : (
        <div className="plugin-option-control">
          {option.type === 'select' ? (
            <Select
              aria-label={option.label}
              value={String(value)}
              disabled={disabled}
              onChange={(event) => change(event.target.value)}
            >
              {option.choices.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </Select>
          ) : option.type === 'number' ? (
            <NumberStepper
              aria-label={option.label}
              value={String(value).trim() ? Number(value) : NaN}
              minValue={
                option.integer && option.min !== undefined ? Math.ceil(option.min) : option.min
              }
              maxValue={
                option.integer && option.max !== undefined ? Math.floor(option.max) : option.max
              }
              step={option.integer ? 1 : 0.1}
              formatOptions={{ maximumFractionDigits: option.integer ? 0 : 100 }}
              isInvalid={invalid}
              isDisabled={disabled}
              commitBehavior="validate"
              validationBehavior="aria"
              onChange={(next) => change(Number.isFinite(next) ? String(next) : '')}
            />
          ) : (
            <Input
              aria-label={option.label}
              value={String(value)}
              maxLength={1000}
              disabled={disabled}
              onChange={(event) => change(event.target.value)}
            />
          )}
          {invalid && <p role="alert">请输入有效数值。</p>}
        </div>
      )}
    </SettingRow>
  );
}
