import { useMemo, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import {
  ArrowDownLeft,
  ArrowUpRight,
  FileText,
  Lightbulb,
  Link2,
  ListTodo,
  Plus,
  Trash2,
} from 'lucide-react';
import { Button, Dialog, Empty, Input } from '@islune/ui';
import { useRecords } from '../../hooks/useRecords';
import { QueryError } from '../../components/QueryState';
import { call, text, type Row } from '../../services/core';
import { useAppStore } from '../../stores/app';

export interface NoteResourceRef {
  pluginId: string;
  resourceType: string;
  resourceId: string;
}
const targets = [
  {
    pluginId: 'official.notes',
    resourceType: 'documents',
    label: '笔记',
    path: '/notes',
    icon: FileText,
  },
  {
    pluginId: 'official.calendar',
    resourceType: 'tasks',
    label: '任务',
    path: '/calendar',
    icon: ListTodo,
  },
  {
    pluginId: 'official.ideas',
    resourceType: 'items',
    label: '想法',
    path: '/ideas',
    icon: Lightbulb,
  },
];
export function noteResourceHref(reference: NoteResourceRef) {
  const target = targets.find(
    (target) =>
      target.pluginId === reference.pluginId && target.resourceType === reference.resourceType,
  );
  return target ? `${target.path}?id=${encodeURIComponent(reference.resourceId)}` : '';
}
const refKey = (reference: NoteResourceRef) =>
  `${reference.pluginId}:${reference.resourceType}:${reference.resourceId}`;
function queryResources(provider: string, resource: string, options: Record<string, unknown> = {}) {
  return call<Row[]>('service_request', {
    pluginId: 'official.notes',
    operation: 'resources.query',
    payload: { provider, resource, action: 'read', ...options },
  });
}

export function NoteResources({
  noteId,
  onInsert,
}: {
  noteId: string;
  onInsert?: (reference: NoteResourceRef, href: string) => void;
}) {
  const outgoing = useRecords('official.notes', 'links', {
    where: { source_id: noteId },
    orderBy: 'created_at',
  });
  const backlinks = useRecords('official.notes', 'links', {
    where: { target_plugin_id: 'official.notes', target_type: 'documents', target_id: noteId },
    orderBy: 'created_at',
  });
  const notify = useAppStore((state) => state.notify);
  const [open, setOpen] = useState(false);
  const [targetIndex, setTargetIndex] = useState(0);
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState<string | null>(null);
  const [visible, setVisible] = useState(8);
  const target = targets[targetIndex];
  const picker = useQuery({
    queryKey: ['records', target.pluginId, target.resourceType, 'note-link-picker'],
    enabled: open,
    queryFn: () => queryResources(target.pluginId, target.resourceType, { limit: 200 }),
  });
  const outgoingRows = outgoing.rows.slice(0, visible);
  const incomingRows = backlinks.rows.slice(0, visible);
  const references = useMemo(() => {
    const values = new Map<string, NoteResourceRef>();
    for (const row of outgoingRows) {
      const reference = {
        pluginId: text(row, 'target_plugin_id'),
        resourceType: text(row, 'target_type'),
        resourceId: text(row, 'target_id'),
      };
      values.set(refKey(reference), reference);
    }
    for (const row of incomingRows) {
      const reference = {
        pluginId: 'official.notes',
        resourceType: 'documents',
        resourceId: text(row, 'source_id'),
      };
      values.set(refKey(reference), reference);
    }
    return [...values.values()];
  }, [outgoing.data, backlinks.data, visible]);
  const details = useQueries({
    queries: references.map((reference) => ({
      queryKey: [
        'records',
        reference.pluginId,
        reference.resourceType,
        'resource',
        reference.resourceId,
      ],
      queryFn: async () =>
        (
          await queryResources(reference.pluginId, reference.resourceType, {
            where: { id: reference.resourceId },
            limit: 1,
          })
        )[0] || null,
      retry: false,
    })),
  });
  const metadata = new Map(
    references.map((reference, index) => [refKey(reference), details[index]]),
  );
  async function add(row: Row) {
    if (adding || (target.pluginId === 'official.notes' && row.id === noteId)) return;
    setAdding(row.id);
    try {
      const reference = {
        pluginId: target.pluginId,
        resourceType: target.resourceType,
        resourceId: row.id,
      };
      if (
        !outgoing.rows.some(
          (link) =>
            text(link, 'target_plugin_id') === reference.pluginId &&
            text(link, 'target_type') === reference.resourceType &&
            text(link, 'target_id') === reference.resourceId,
        )
      )
        await outgoing.insert.mutateAsync({
          source_id: noteId,
          target_plugin_id: reference.pluginId,
          target_type: reference.resourceType,
          target_id: reference.resourceId,
        });
      onInsert?.(reference, noteResourceHref(reference));
      setOpen(false);
      notify('资源关联已保存');
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setAdding(null);
    }
  }
  function resourceLabel(reference: NoteResourceRef) {
    const query = metadata.get(refKey(reference));
    const row = query?.data;
    if (row)
      return (
        text(row, 'title') || text(row, 'name') || text(row, 'content').slice(0, 80) || '未命名资源'
      );
    return query?.isPending ? '正在读取资源…' : '来源已删除、停用或不可用';
  }
  function referenceRow(link: Row, incoming: boolean) {
    const reference: NoteResourceRef = incoming
      ? {
          pluginId: 'official.notes',
          resourceType: 'documents',
          resourceId: text(link, 'source_id'),
        }
      : {
          pluginId: text(link, 'target_plugin_id'),
          resourceType: text(link, 'target_type'),
          resourceId: text(link, 'target_id'),
        };
    const target = targets.find(
      (target) =>
        target.pluginId === reference.pluginId && target.resourceType === reference.resourceType,
    );
    const Icon = target?.icon || Link2;
    const href = noteResourceHref(reference);
    const title = resourceLabel(reference);
    return (
      <div
        key={link.id}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 9,
          padding: '8px 0',
          fontSize: 11,
          borderBottom: '1px solid var(--border)',
        }}
      >
        <Icon size={13} className="muted" />
        {href ? (
          <Link
            to={href}
            style={{
              flex: 1,
              minWidth: 0,
              overflow: 'hidden',
              whiteSpace: 'nowrap',
              textOverflow: 'ellipsis',
            }}
            title={`${title}\n${reference.pluginId} / ${reference.resourceId}`}
          >
            {title}
          </Link>
        ) : (
          <span style={{ flex: 1 }}>{title}</span>
        )}
        <small className="muted" style={{ fontSize: 9 }}>
          {target?.label || reference.resourceType}
        </small>
        {!incoming && (
          <Button
            type="button"
            variant="ghost"
            aria-label={`移除关联 ${title}`}
            onClick={() => outgoing.remove.mutate(link.id)}
          >
            <Trash2 size={12} />
          </Button>
        )}
      </div>
    );
  }
  return (
    <section
      className="note-resources"
      style={{ marginTop: 26, paddingTop: 18, borderTop: '1px solid var(--border)' }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 10,
        }}
      >
        <h3
          style={{
            display: 'flex',
            gap: 7,
            alignItems: 'center',
            fontSize: 12,
            fontWeight: 550,
            margin: 0,
          }}
        >
          <Link2 size={14} /> 关联资源
        </h3>
        <Button type="button" variant="ghost" onClick={() => setOpen(true)}>
          <Plus size={13} /> 添加引用
        </Button>
      </div>
      <QueryError
        error={outgoing.error || backlinks.error}
        retry={() => {
          void outgoing.refetch();
          void backlinks.refetch();
        }}
      />
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))',
          gap: 22,
        }}
      >
        <div>
          <p
            className="muted"
            style={{
              display: 'flex',
              gap: 5,
              alignItems: 'center',
              fontSize: 10,
              margin: '0 0 5px',
            }}
          >
            <ArrowUpRight size={12} /> 本文引用 · {outgoing.rows.length}
          </p>
          {outgoingRows.map((row) => referenceRow(row, false))}
          {!outgoing.isPending && !outgoing.rows.length && (
            <p className="muted" style={{ fontSize: 11 }}>
              还没有出链
            </p>
          )}
        </div>
        <div>
          <p
            className="muted"
            style={{
              display: 'flex',
              gap: 5,
              alignItems: 'center',
              fontSize: 10,
              margin: '0 0 5px',
            }}
          >
            <ArrowDownLeft size={12} /> 被这些笔记引用 · {backlinks.rows.length}
          </p>
          {incomingRows.map((row) => referenceRow(row, true))}
          {!backlinks.isPending && !backlinks.rows.length && (
            <p className="muted" style={{ fontSize: 11 }}>
              还没有反向链接
            </p>
          )}
        </div>
      </div>
      {(outgoing.rows.length > visible || backlinks.rows.length > visible) && (
        <Button type="button" variant="ghost" onClick={() => setVisible((count) => count + 10)}>
          显示更多
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="引用资源"
        description="引用保留来源链接，不会复制其他插件的内部记录。"
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '110px minmax(0,1fr)',
            gap: 10,
            marginBottom: 15,
          }}
        >
          <select
            className="input"
            aria-label="资源类型"
            value={targetIndex}
            onChange={(event) => {
              setTargetIndex(Number(event.target.value));
              setSearch('');
            }}
          >
            {targets.map((target, index) => (
              <option key={target.pluginId} value={index}>
                {target.label}
              </option>
            ))}
          </select>
          <Input
            aria-label="搜索可引用资源"
            placeholder="按标题搜索…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <QueryError error={picker.error} retry={picker.refetch} />
        <div style={{ maxHeight: '45vh', overflow: 'auto' }}>
          {picker.isPending && <p className="muted">正在读取资源…</p>}
          {(picker.data || [])
            .filter(
              (row) =>
                !(target.pluginId === 'official.notes' && row.id === noteId) &&
                `${text(row, 'title')} ${text(row, 'content')}`
                  .toLocaleLowerCase()
                  .includes(search.toLocaleLowerCase()),
            )
            .map((row) => (
              <div
                key={row.id}
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'center',
                  padding: '10px 0',
                  borderBottom: '1px solid var(--border)',
                }}
              >
                <target.icon size={15} />
                <span style={{ flex: 1, fontSize: 12 }}>
                  {text(row, 'title') || text(row, 'content').slice(0, 80) || '未命名'}
                </span>
                <Button
                  type="button"
                  busy={adding === row.id}
                  disabled={!!adding}
                  onClick={() => void add(row)}
                >
                  {onInsert ? '插入引用' : '添加关联'}
                </Button>
              </div>
            ))}
          {picker.isSuccess &&
            !(picker.data || []).some(
              (row) =>
                !(target.pluginId === 'official.notes' && row.id === noteId) &&
                `${text(row, 'title')} ${text(row, 'content')}`
                  .toLocaleLowerCase()
                  .includes(search.toLocaleLowerCase()),
            ) && <Empty title="没有匹配的资源" description="创建对应内容或调整搜索条件后再试。" />}
        </div>
      </Dialog>
    </section>
  );
}

export default NoteResources;
