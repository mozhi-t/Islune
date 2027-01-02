import { toast } from '../services/feedback';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Button, SettingGroup } from '@islune/ui';
import { Asterisk, TriangleAlert } from 'lucide-react';
import { call, settings } from '../services/core';
import {
  captureShortcutValue,
  formatShortcut,
  matchesShortcut,
  shortcutDefinitions,
  shortcutForEvent,
  shortcutGroups,
  shortcutIds,
  shortcutsQueryKey,
  shortcutValue,
  type ShortcutId,
  type StoredShortcuts,
} from '../services/shortcuts';

const shortcutMutationKey = ['save-shortcut'];
const recordingHint = '按下含 Ctrl 或 ⌘ 的组合键，按 Esc 取消';
const editingShortcuts = ['CommandOrControl+Z', 'CommandOrControl+Shift+Z', 'CommandOrControl+Y'];

type ShortcutChange = { id: ShortcutId; accelerator: string | null };
type ShortcutIssue = ShortcutChange & { message: string };

type LocalShortcuts = {
  queryKey: readonly string[];
  queryFn: () => Promise<StoredShortcuts | null>;
  value: typeof shortcutValue;
  save: (change: ShortcutChange) => Promise<StoredShortcuts>;
};

export function ShortcutSettings({ local }: { local?: LocalShortcuts } = {}) {
  const value = local?.value ?? shortcutValue;
  const queryKey = local?.queryKey ?? shortcutsQueryKey;
  const query = useQuery({
    queryKey,
    queryFn: local?.queryFn ?? (() => settings.get<StoredShortcuts>('ui.shortcuts')),
  });
  const client = useQueryClient();
  const [editing, setEditing] = useState<ShortcutId | null>(null);
  const [error, setError] = useState<ShortcutIssue | null>(null);
  const saving = useRef(false);
  const isSaving = useIsMutating({ mutationKey: shortcutMutationKey }) > 0;
  const recording = editing !== null;
  const mutation = useMutation({
    mutationKey: shortcutMutationKey,
    mutationFn:
      local?.save ?? ((args: ShortcutChange) => call<StoredShortcuts>('shortcut_set', args)),
    onMutate: () => client.cancelQueries({ queryKey }),
    onSuccess: async (values, { accelerator }) => {
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, values);
      setEditing(null);
      toast.success(accelerator === null ? '已恢复默认快捷键' : '快捷键设置成功');
    },
    onError: (error, change) => setError({ ...change, message: error.message }),
    onSettled: () => {
      saving.current = false;
    },
  });

  function changeShortcut(change: ShortcutChange, event?: KeyboardEvent) {
    if (isSaving || saving.current) return;
    const { id, accelerator } = change;
    const reset = accelerator === null;
    const target = accelerator ?? shortcutDefinitions[id].default;
    if (reset) setEditing(null);
    const matches = (binding: string) =>
      binding.toLowerCase() === target.toLowerCase() || (event && matchesShortcut(event, binding));
    const conflict = shortcutIds.find((other) => other !== id && matches(value(other, query.data)));
    const occupiedBy = conflict
      ? shortcutDefinitions[conflict].label
      : !local && matches(captureShortcutValue(query.data))
        ? '快速收集'
        : editingShortcuts.some(matches)
          ? '撤销 / 重做'
          : matches('CommandOrControl+Enter')
            ? '提交内容'
            : null;
    if (occupiedBy) {
      setError({ ...change, message: `${reset ? '默认快捷键' : ''}已用于「${occupiedBy}」` });
      return;
    }
    setError(null);
    saving.current = true;
    mutation.mutate(change);
  }

  const record = useEffectEvent((accelerator: string, event?: KeyboardEvent) => {
    if (editing) changeShortcut({ id: editing, accelerator }, event);
  });

  const recordGlobalShortcut = useEffectEvent(() => record(captureShortcutValue(query.data)));

  useEffect(() => {
    if (local || !isTauri()) return;
    // The OS can dispatch the registered binding before the webview receives a keydown.
    const listener = listen('record-global-shortcut', () => recordGlobalShortcut(), {
      target: 'main',
    });
    return () => {
      void listener.then((unlisten) => unlisten()).catch(console.error);
    };
  }, [local]);

  useEffect(() => {
    if (!recording) return;
    const cancel = () => setEditing(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') {
        cancel();
        return;
      }
      if (event.repeat || event.isComposing || event.getModifierState('AltGraph')) return;
      const accelerator = shortcutForEvent(event);
      if (accelerator) record(accelerator, event);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', cancel);

    const native = !local && isTauri();
    if (native) void call('shortcut_recording', { active: true }).catch(console.error);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', cancel);
      if (native) void call('shortcut_recording', { active: false }).catch(console.error);
    };
  }, [recording, local]);

  const prompt = isSaving ? '正在保存…' : '请按下快捷键';
  return (
    <>
      {shortcutGroups.map((group) => (
        <SettingGroup key={group.title} title={group.title}>
          {group.ids.map((id) => {
            const definition = shortcutDefinitions[id];
            const active = editing === id;
            const issue = error?.id === id && (active || error.accelerator === null) ? error : null;
            const resetIssue = issue?.accelerator === null;
            const text = issue?.accelerator
              ? formatShortcut(issue.accelerator)
              : active
                ? prompt
                : formatShortcut(value(id, query.data));
            const statusId = `shortcut-status-${id}`;
            return (
              <div className="setting-row shortcut-row" key={id} id={`setting-shortcut-${id}`}>
                <div>
                  <strong className="shortcut-setting-label">
                    {definition.label}
                    {definition.global && <Asterisk size={14} role="img" aria-label="全局快捷键" />}
                  </strong>
                </div>
                <div className="shortcut-control">
                  <div className="shortcut-actions">
                    <Button
                      variant="outline"
                      className="shortcut-button"
                      data-conflict={issue?.accelerator ? '' : undefined}
                      aria-label={`${definition.label}，${text}`}
                      aria-description={active ? recordingHint : undefined}
                      aria-describedby={issue?.accelerator ? statusId : undefined}
                      aria-busy={active && isSaving}
                      disabled={isTauri() && query.isPending}
                      title={active ? recordingHint : undefined}
                      onBlur={() => setEditing((current) => (current === id ? null : current))}
                      onClick={(event) => {
                        if (isSaving || saving.current) return;
                        event.currentTarget.focus();
                        setEditing(active ? null : id);
                        setError(null);
                      }}
                    >
                      {issue?.accelerator && <TriangleAlert size={15} aria-hidden="true" />}
                      {text}
                    </Button>
                    <Button
                      variant="outline"
                      className="shortcut-reset"
                      data-conflict={resetIssue ? '' : undefined}
                      aria-label={`重置${definition.label}快捷键`}
                      aria-describedby={resetIssue ? statusId : undefined}
                      disabled={isTauri() && query.isPending}
                      aria-disabled={isSaving || undefined}
                      onClick={() => changeShortcut({ id, accelerator: null })}
                    >
                      {resetIssue && <TriangleAlert size={15} aria-hidden="true" />}
                      重置
                    </Button>
                  </div>
                  <div id={statusId} className="shortcut-status" aria-live="polite">
                    {issue?.message}
                  </div>
                </div>
              </div>
            );
          })}
        </SettingGroup>
      ))}
    </>
  );
}
