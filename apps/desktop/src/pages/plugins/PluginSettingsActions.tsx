import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Checkbox, confirmDialog, PageLoading, QueryError, Table } from '@islune/ui';
import type { PluginValueOption } from '@islune/plugin-protocol';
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
  const name = plugin.settings?.beforeSave;
  if (!name) return true;
  const prompt = await call<{ title: string; description: string } | null>('plugin_procedure', {
    id: plugin.id,
    name,
    readOnly: true,
    payload: { previous, next },
  });
  if (!prompt) return true;
  return confirmDialog({
    title: prompt.title,
    description: prompt.description,
    variant: 'danger',
    confirmLabel: '确认并保存',
  });
}

interface Collection {
  items: { id: string; title: string; cells: (string | number | { date: string })[] }[];
  hasMore: boolean;
  columns: string[];
  action: string;
  warning: string;
}

export function PluginCollection({
  pluginId,
  name,
  title,
  onBack,
}: {
  pluginId: string;
  name: string;
  title: string;
  onBack: () => void;
}) {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  const inventoryKey = ['plugin-collection', pluginId, name];
  const inventory = useQuery({
    queryKey: [...inventoryKey, search, page],
    queryFn: () =>
      call<Collection>('plugin_procedure', {
        id: pluginId,
        name,
        readOnly: true,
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

  async function removeSelection() {
    const ids = [...selected];
    if (busy || !ids.length) return;
    setBusy(true);
    try {
      if (!inventory.data) return;
      if (
        !(await confirmDialog({
          title: inventory.data.action,
          description: inventory.data.warning,
          confirmLabel: '确认删除',
          variant: 'danger',
        }))
      )
        return;
      const { message } = await call<{ message: string }>('plugin_procedure', {
        id: pluginId,
        name,
        payload: { ids },
      });
      setSelected(new Set());
      setPage(0);
      await client.invalidateQueries({ queryKey: inventoryKey });
      notify(message);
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
        label={`搜索${title}`}
        value={search}
        onChange={(value) => {
          setSearch(value);
          setPage(0);
        }}
      />
      <QueryError retryVariant="outline" error={inventory.error} retry={inventory.refetch} />
      {inventory.isPending ? (
        <PageLoading size={48} label={`正在加载${title}`} />
      ) : (
        <Table variant="secondary">
          <Table.ScrollContainer>
            <Table.Content aria-label={title}>
              <Table.Header>
                {(inventory.data?.columns ?? []).map((label, i) => (
                  <Table.Column key={i} isRowHeader={i === 0}>
                    {label}
                  </Table.Column>
                ))}
              </Table.Header>
              <Table.Body renderEmptyState={() => (search ? '没有匹配项' : '暂无记录')}>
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
                    {row.cells.map((value, i) => (
                      <Table.Cell key={i}>
                        {typeof value === 'object' ? new Date(value.date).toLocaleString() : value}
                      </Table.Cell>
                    ))}
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
        </Table>
      )}
      {(page > 0 || inventory.data?.hasMore) && (
        <nav className="plugin-settings-history-actions" aria-label="记录分页">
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
        <span aria-live="polite">已选 {selected.size} 项</span>
        <Button
          variant="outline"
          outlineTone="danger"
          busy={busy}
          disabled={!selected.size}
          onClick={() => void removeSelection()}
        >
          {inventory.data?.action ?? '删除所选'}
        </Button>
      </div>
    </div>
  );
}
