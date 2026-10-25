import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Dialog, DialogFooter, SettingGroup } from '@islune/ui';
import { call, settings } from '../services/core';
import { defaultShortcuts } from '../services/shortcuts';
import { useAppStore } from '../stores/app';

const labels: Record<string, string> = {
  search: '搜索与命令',
  new: '快速新建',
  capture: '全局快捷收集',
  settings: '打开设置',
  close: '关闭当前页面',
  restore: '恢复关闭的页面',
};
export function ShortcutSettings() {
  const query = useQuery({
    queryKey: ['shortcuts'],
    queryFn: () => settings.get<Record<string, string>>('ui.shortcuts'),
  });
  const client = useQueryClient();
  const notify = useAppStore((s) => s.notify);
  const [editing, setEditing] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const values = { ...defaultShortcuts, ...query.data };
  async function save() {
    if (!editing || !key) return;
    if (Object.entries(values).some(([id, v]) => id !== editing && v === key)) {
      setError('此组合已用于其他操作');
      return;
    }
    try {
      if (editing === 'capture') await call('shortcut_set', { accelerator: key });
      await settings.set('ui.shortcuts', { ...values, [editing]: key });
      await client.invalidateQueries({ queryKey: ['shortcuts'] });
      setEditing(null);
      notify('快捷键已保存');
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <>
      {[
        { title: '应用内操作', ids: ['search', 'new', 'settings', 'close', 'restore'] },
        { title: '全局收集', ids: ['capture'] },
      ].map((group) => (
        <SettingGroup key={group.title} title={group.title}>
          {group.ids
            .map((id) => [id, labels[id]])
            .map(([id, label]) => (
              <div className="setting-row" key={id}>
                <div>
                  <strong>{label}</strong>
                  {id === 'capture' && <p>后台可用，注册时会检查系统占用</p>}
                </div>
                <Button
                  onClick={() => {
                    setEditing(id);
                    setKey('');
                    setError('');
                  }}
                >
                  {values[id].replaceAll('CommandOrControl', 'Ctrl / ⌘').replaceAll('+', ' + ')}
                </Button>
              </div>
            ))}
        </SettingGroup>
      ))}
      <SettingGroup title="编辑操作">
        <div className="setting-row">
          <strong>撤销 / 重做</strong>
          <kbd className="badge badge-gray">Ctrl / ⌘ + Z / Shift + Z</kbd>
        </div>
      </SettingGroup>
      <Dialog
        open={!!editing}
        onOpenChange={(v) => {
          if (!v) setEditing(null);
        }}
        title={`修改${editing ? labels[editing] : ''}快捷键`}
        description="点击下方输入区并按下组合键，需要包含 Ctrl 或 ⌘。"
      >
        <div
          tabIndex={0}
          role="textbox"
          aria-label="按下快捷键"
          className="input"
          style={{ padding: 25, textAlign: 'center' }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' || e.key === 'Tab') return;
            e.preventDefault();
            if (!(e.ctrlKey || e.metaKey) || ['Control', 'Meta', 'Shift', 'Alt'].includes(e.key))
              return;
            const key =
              e.code === 'Space'
                ? 'Space'
                : e.key === ','
                  ? 'Comma'
                  : e.key.length === 1
                    ? e.key.toUpperCase()
                    : e.key;
            setKey(
              [
                'CommandOrControl',
                ...(e.shiftKey ? ['Shift'] : []),
                ...(e.altKey ? ['Alt'] : []),
                key,
              ].join('+'),
            );
            setError('');
          }}
        >
          {key.replaceAll('CommandOrControl', 'Ctrl / ⌘').replaceAll('+', ' + ') ||
            '点击这里，然后按下组合键'}
        </div>
        {error && <p style={{ color: '#d54d54', marginTop: 12 }}>{error}</p>}
        <DialogFooter>
          <Button onClick={() => setEditing(null)}>取消</Button>
          <Button variant="primary" disabled={!key} onClick={save}>
            保存快捷键
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
