import { confirmDialog } from '@islune/ui';
import { call } from '../../services/core';
import { PluginSettingsPanel } from '../plugins/PluginSettingsPanel';
import type { InstalledPlugin } from '../plugins/plugin-management';

export function TaskSettings({ plugin }: { plugin: InstalledPlugin }) {
  return (
    <PluginSettingsPanel
      plugin={plugin}
      confirmChange={async (key, value, previous) => {
        const next = { ...previous, [key]: value };
        if (next.completedCleanup !== true || next.completedOverflow !== 'purge') return true;
        const previouslyPermanent =
          previous.completedCleanup === true && previous.completedOverflow === 'purge';
        const lowerLimit =
          key === 'completedLimit' && Number(value) < Number(previous.completedLimit);
        if (previouslyPermanent && !lowerLimit) return true;
        const { count } = await call<{ count: number }>('service_request', {
          pluginId: plugin.id,
          operation: 'taskList.completedCount',
          payload: {},
        });
        const excess = Math.max(0, count - Number(next.completedLimit ?? 1000));
        return confirmDialog({
          title: '启用永久清理？',
          description: `当前超出上限 ${excess} 项。保存后，超额任务会被永久删除，无法从回收站恢复。`,
          variant: 'danger',
          confirmLabel: '确认并保存',
        });
      }}
    />
  );
}
