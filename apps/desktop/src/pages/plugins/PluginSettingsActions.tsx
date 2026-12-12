import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Checkbox, confirmDialog, PageLoading, QueryError, Table } from '@islune/ui';
import type { PluginValueOption } from '@workspace/plugin-protocol';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { PluginSearch } from './PluginControls';
import type { InstalledPlugin } from './plugin-management';

type Settings = Record<string, PluginValueOption['default']>;

export async function confirmPluginSettingsSave(
  plugin: InstalledPlugin,
  previous: Settings,
  next: Settings,
) {
  if (
    !plugin.official ||
    plugin.id !== 'official.task-list' ||
    next.completedCleanup !== true ||
    next.completedOverflow !== 'purge'
  ) {
    return true;
  }
  const limit = Number(next.completedLimit ?? 1000);
  const previouslyPermanent =
    previous.completedCleanup === true && previous.completedOverflow === 'purge';
  if (previouslyPermanent && limit >= Number(previous.completedLimit ?? 1000)) return true;

  const { count } = await call<{ count: number }>('service_request', {
    pluginId: plugin.id,
    operation: 'taskList.completedCount',
    payload: {},
  });
  return confirmDialog({
    title: '启用永久清理？',
    description: `当前超出上限 ${Math.max(0, count - limit)} 项。保存后，超额任务会被永久删除，无法从回收站恢复。`,
    variant: 'danger',
    confirmLabel: '确认并保存',
  });
}

interface SnapshotInventory {
  items: { id: string; title: string; count: number; lastSnapshot: string }[];
  hasMore: boolean;
}

export function PluginSettingsHistory({
  pluginId,
  onBack,
}: {
  pluginId: string;
  onBack: () => void;
}) {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const inventoryKey = ['notes-snapshot-inventory', pluginId];
  const inventory = useQuery({
    queryKey: [...inventoryKey, search, page],
    queryFn: () =>
      call<SnapshotInventory>('database_request', {
        pluginId,
        operation: 'notes.historyInventory',
        payload: { search, offset: page * 50 },
      }),
    placeholderData: keepPreviousData,
  });

  function toggle(id: string, checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function removeSnapshots() {
    const ids = [...selected];
    if (busy || !ids.length) return;
    setBusy(true);
    try {
      const confirmed = await confirmDialog({
        title: '删除历史快照',
        description: `将永久删除所选 ${ids.length} 篇笔记的历史快照。笔记正文会保留。`,
        confirmLabel: '删除快照',
        variant: 'danger',
      });
      if (!confirmed) return;
      const { deleted } = await call<{ deleted: number }>('database_request', {
        pluginId,
        operation: 'notes.historyClear',
        payload: { documentIds: ids },
      });
      setSelected(new Set());
      setPage(0);
      await client.invalidateQueries({ queryKey: inventoryKey });
      notify(`已删除 ${deleted} 条历史快照记录`);
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="plugin-settings-history">
      <Button variant="outline" disabled={busy} onClick={onBack}>
        返回设置
      </Button>
      <PluginSearch
        label="搜索包含快照的笔记"
        value={search}
        onChange={(value) => {
          setSearch(value);
          setPage(0);
        }}
      />
      <QueryError retryVariant="outline" error={inventory.error} retry={inventory.refetch} />
      {inventory.isPending ? (
        <PageLoading size={48} label="正在加载历史快照" />
      ) : (
        <Table variant="secondary">
          <Table.ScrollContainer>
            <Table.Content aria-label="笔记历史快照">
              <Table.Header>
                <Table.Column isRowHeader>笔记</Table.Column>
                <Table.Column>快照数</Table.Column>
                <Table.Column>最近快照</Table.Column>
              </Table.Header>
              <Table.Body renderEmptyState={() => (search ? '没有匹配的笔记' : '暂无历史快照')}>
                {(inventory.data?.items ?? []).map((row) => (
                  <Table.Row key={row.id} id={row.id}>
                    <Table.Cell>
                      <Checkbox
                        checked={selected.has(row.id)}
                        disabled={
                          busy ||
                          inventory.isPlaceholderData ||
                          (selected.size >= 2500 && !selected.has(row.id))
                        }
                        aria-label={`选择${row.title}`}
                        onChange={(event) => toggle(row.id, event.target.checked)}
                      >
                        {row.title}
                      </Checkbox>
                    </Table.Cell>
                    <Table.Cell>{row.count}</Table.Cell>
                    <Table.Cell>{new Date(row.lastSnapshot).toLocaleString()}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
        </Table>
      )}
      {(page > 0 || inventory.data?.hasMore) && (
        <nav className="plugin-settings-history-actions" aria-label="快照分页">
          <Button
            variant="outline"
            disabled={busy || inventory.isPlaceholderData || page === 0}
            onClick={() => setPage(page - 1)}
          >
            上一页
          </Button>
          <span>第 {page + 1} 页</span>
          <Button
            variant="outline"
            disabled={busy || inventory.isPlaceholderData || !inventory.data?.hasMore}
            onClick={() => setPage(page + 1)}
          >
            下一页
          </Button>
        </nav>
      )}
      <div className="plugin-settings-history-actions">
        <span aria-live="polite">已选 {selected.size} 篇笔记</span>
        <Button
          variant="outline"
          outlineTone="danger"
          busy={busy}
          disabled={!selected.size}
          onClick={() => void removeSnapshots()}
        >
          删除所选快照
        </Button>
      </div>
    </div>
  );
}
