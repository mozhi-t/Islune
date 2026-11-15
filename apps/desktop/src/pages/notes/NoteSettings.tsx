import { useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { Button, Checkbox, confirmDialog, Loading, QueryError, Sheet, Table } from '@islune/ui';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { PluginSearch } from '../plugins/PluginControls';
import { PluginSettingsPanel } from '../plugins/PluginSettingsPanel';
import { pluginOptionsKey, type InstalledPlugin } from '../plugins/plugin-management';

interface SnapshotInventory {
  items: { id: string; title: string; count: number; lastSnapshot: string }[];
  hasMore: boolean;
}

function request<T>(operation: string, payload: object = {}) {
  return call<T>('database_request', { pluginId: 'official.notes', operation, payload });
}

export function NoteSettings({ plugin }: { plugin: InstalledPlugin }) {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const [managing, setManaging] = useState(false);
  const [resetting, setResetting] = useState(false);
  const native = isTauri();

  async function resetTypography() {
    setResetting(true);
    try {
      const values = await request('notes.resetTypography');
      client.setQueryData(pluginOptionsKey(plugin.id), values);
      notify('已恢复默认排版');
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setResetting(false);
    }
  }

  return (
    <>
      <PluginSettingsPanel
        plugin={plugin}
        renderAction={(option) => {
          if (option.action === 'manageSnapshots')
            return (
              <Button disabled={!native} onClick={() => setManaging(true)}>
                管理
              </Button>
            );
          if (option.action === 'resetTypography')
            return (
              <Button disabled={!native} busy={resetting} onClick={() => void resetTypography()}>
                恢复
              </Button>
            );
          return null;
        }}
      />
      {managing && <NoteSnapshotManager onClose={() => setManaging(false)} />}
    </>
  );
}

function NoteSnapshotManager({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const inventory = useQuery({
    queryKey: ['notes-snapshot-inventory', search, page],
    queryFn: () =>
      request<SnapshotInventory>('notes.historyInventory', { search, offset: page * 50 }),
    placeholderData: keepPreviousData,
  });
  const rows = inventory.data?.items ?? [];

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
      if (
        !(await confirmDialog({
          title: '删除历史快照',
          description: `将永久删除所选 ${ids.length} 篇笔记的历史快照。笔记正文会保留。`,
          confirmLabel: '删除快照',
          variant: 'danger',
        }))
      )
        return;
      const result = await request<{ deleted: number }>('notes.historyClear', { documentIds: ids });
      setSelected(new Set());
      setPage(0);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['notes-snapshot-inventory'] }),
        client.invalidateQueries({ queryKey: ['notes-history'] }),
        client.invalidateQueries({ queryKey: ['notes-history-detail'] }),
      ]);
      notify(`已删除 ${result.deleted} 条历史快照记录`);
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open
      placement="right"
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title="管理历史快照"
      footer={
        <>
          <span aria-live="polite">已选 {selected.size} 篇笔记</span>
          <Button
            variant="danger"
            busy={busy}
            disabled={!selected.size}
            onClick={() => void removeSnapshots()}
          >
            删除所选快照
          </Button>
        </>
      }
    >
      <PluginSearch
        label="搜索包含快照的笔记"
        value={search}
        onChange={(value) => {
          setSearch(value);
          setPage(0);
        }}
      />
      <QueryError error={inventory.error} retry={inventory.refetch} />
      {inventory.isPending ? (
        <Loading />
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
                {rows.map((row) => (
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
        <ButtonGroupNavigation
          page={page}
          busy={inventory.isPlaceholderData || busy}
          hasMore={inventory.data?.hasMore === true}
          go={setPage}
        />
      )}
    </Sheet>
  );
}

function ButtonGroupNavigation({
  page,
  busy,
  hasMore,
  go,
}: {
  page: number;
  busy: boolean;
  hasMore: boolean;
  go: (page: number) => void;
}) {
  return (
    <nav aria-label="快照分页">
      <Button disabled={busy || page === 0} onClick={() => go(page - 1)}>
        上一页
      </Button>
      <span> 第 {page + 1} 页 </span>
      <Button disabled={busy || !hasMore} onClick={() => go(page + 1)}>
        下一页
      </Button>
    </nav>
  );
}
