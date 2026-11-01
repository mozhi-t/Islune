import { Textarea } from '@islune/ui';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { open } from '@tauri-apps/plugin-dialog';
import {
  Archive,
  ArrowUpRight,
  CheckSquare,
  FileText,
  ImagePlus,
  Lightbulb,
  Plus,
  Shapes,
  Star,
  Trash2,
} from 'lucide-react';
import { Badge, Button, confirmDialog, Dialog, Empty, Input } from '@islune/ui';
import { PageHeader } from '../../components/PageHeader';
import { QueryError } from '../../components/QueryState';
import { useRecords } from '../../hooks/useRecords';
import { call, jsonArray, number, text, type Row } from '../../services/core';
import { useAppStore } from '../../stores/app';

export default function Ideas() {
  const records = useRecords('official.ideas', 'items', {
    orderBy: 'created_at',
    descending: true,
  });
  const boards = useRecords('official.whiteboard', 'boards');
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<Row | null>(null);
  const [boardIdea, setBoardIdea] = useState<Row | null>(null);
  const notify = useAppStore((s) => s.notify);
  const client = useQueryClient();
  async function collect() {
    if (!content.trim() && !attachments.length) return;
    const row = {
      content: content.trim(),
      title: content.split('\n')[0].slice(0, 100) || '图片灵感',
      tags: tags
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean),
      url: /^https?:\/\//.test(content.trim()) ? content.trim() : '',
      attachment_ids: attachments,
      status: 'inbox',
    };
    if (edit) await records.update.mutateAsync({ id: edit.id, values: row });
    else await records.insert.mutateAsync(row);
    setContent('');
    setTags('');
    setAttachments([]);
    setEdit(null);
    notify('想法已保存');
  }
  async function attach() {
    try {
      const path = await open({
        multiple: false,
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
      });
      if (typeof path === 'string') {
        const result = await call<{ id: string }>('attachment_import', {
          path,
          pluginId: 'official.ideas',
        });
        setAttachments((v) => [...v, result.id]);
        notify('图片已添加');
      }
    } catch (e) {
      notify((e as Error).message, 'error');
    }
  }
  async function convert(idea: Row, target: string, targetId?: string) {
    setBusy(true);
    try {
      await call('resource_request', {
        caller: 'official.ideas',
        operation: 'resources.convert',
        payload: {
          source: { pluginId: 'official.ideas', resourceType: 'items', resourceId: idea.id },
          target,
          targetId,
        },
      });
      await client.invalidateQueries({ queryKey: ['records'] });
      setBoardIdea(null);
      notify(
        target === 'note' ? '已转换为笔记' : target === 'task' ? '已转换为任务' : '已加入白板',
      );
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const rows = records.rows.filter(
    (r) =>
      (filter === 'all' ||
        (filter === 'favorites'
          ? !!number(r, 'favorite')
          : text(r, 'status', 'inbox') === filter)) &&
      `${text(r, 'content')} ${jsonArray(r, 'tags').join(' ')}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  return (
    <>
      <PageHeader
        title="碎片想法"
        meta={
          <Badge color="orange">
            {records.rows.filter((r) => text(r, 'status', 'inbox') === 'inbox').length} 条待整理
          </Badge>
        }
      />
      <QueryError error={records.error} retry={records.refetch} />
      <section className="capture-composer surface">
        <Textarea
          aria-label="想法内容"
          placeholder="此刻，你在想什么？链接、一段话，或一个还不完整的念头……"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void collect();
          }}
        />
        {attachments.length > 0 && (
          <IdeaImages
            ids={attachments}
            onRemove={(id) => setAttachments((v) => v.filter((item) => item !== id))}
          />
        )}
        <div className="capture-composer-footer">
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <Button variant="ghost" aria-label="添加图片" onClick={attach}>
              <ImagePlus size={16} />
              {attachments.length > 0 && attachments.length}
            </Button>
            <Input
              aria-label="想法标签"
              style={{ border: 0, background: 'transparent', color: 'var(--muted)', fontSize: 11 }}
              placeholder="# 添加标签，用逗号分隔"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
          </div>
          <div style={{ display: 'flex', gap: 7 }}>
            {edit && (
              <Button
                onClick={() => {
                  setEdit(null);
                  setContent('');
                  setTags('');
                  setAttachments([]);
                }}
              >
                取消编辑
              </Button>
            )}
            <Button
              variant="primary"
              busy={records.insert.isPending || records.update.isPending}
              disabled={!content.trim() && !attachments.length}
              onClick={collect}
            >
              <Plus size={14} />
              {edit ? '保存修改' : '收集想法'}
            </Button>
          </div>
        </div>
      </section>
      <div className="filter-tabs">
        {[
          ['all', '全部'],
          ['inbox', '待整理'],
          ['converted', '已整理'],
          ['favorites', '收藏'],
          ['archived', '归档'],
        ].map(([id, title]) => (
          <Button
            variant="ghost"
            className={filter === id ? 'active' : ''}
            key={id}
            onClick={() => setFilter(id)}
          >
            {title}
          </Button>
        ))}
        <Input placeholder="搜索想法…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="cards-grid">
        {rows.map((idea) => (
          <article className="idea-card surface" key={idea.id}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginBottom: 14 }}>
              <Lightbulb size={14} color="#c39c55" />
              <span className="muted" style={{ fontSize: 10 }}>
                {text(idea, 'created_at').slice(0, 10)}
              </span>
              <Button
                variant="ghost"
                aria-label="收藏想法"
                style={{ marginLeft: 'auto', padding: 3, minHeight: 22 }}
                onClick={() =>
                  records.update.mutate({
                    id: idea.id,
                    values: { favorite: number(idea, 'favorite') ? 0 : 1 },
                  })
                }
              >
                <Star size={13} fill={number(idea, 'favorite') ? '#d5b66f' : 'none'} />
              </Button>
            </div>
            <p
              onDoubleClick={() => {
                setEdit(idea);
                setContent(text(idea, 'content'));
                setTags(jsonArray(idea, 'tags').join(', '));
                setAttachments(jsonArray(idea, 'attachment_ids'));
                window.scrollTo(0, 0);
              }}
            >
              {text(idea, 'content')}
            </p>
            <IdeaImages ids={jsonArray(idea, 'attachment_ids')} />
            {text(idea, 'url') && (
              <a
                href={text(idea, 'url')}
                onClick={(e) => {
                  e.preventDefault();
                  void call('external_open', { url: text(idea, 'url') }).catch((e) =>
                    notify(e.message, 'error'),
                  );
                }}
                className="widget-list-row"
              >
                <ArrowUpRight size={12} />
                打开链接
              </a>
            )}
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 16 }}>
              {jsonArray(idea, 'tags').map((t) => (
                <Badge key={t} color="gray">
                  #{t}
                </Badge>
              ))}
              {jsonArray(idea, 'attachment_ids').length > 0 && (
                <Badge color="gray">{jsonArray(idea, 'attachment_ids').length} 张图片</Badge>
              )}
            </div>
            <footer className="idea-card-footer">
              <div style={{ display: 'flex', gap: 3 }}>
                <Button
                  variant="ghost"
                  aria-label="转换为笔记"
                  title="转为笔记"
                  disabled={busy}
                  onClick={() => convert(idea, 'note')}
                >
                  <FileText size={13} />
                </Button>
                <Button
                  variant="ghost"
                  aria-label="转换为任务"
                  title="转为任务"
                  disabled={busy}
                  onClick={() => convert(idea, 'task')}
                >
                  <CheckSquare size={13} />
                </Button>
                <Button
                  variant="ghost"
                  aria-label="添加到白板"
                  title="添加到白板"
                  onClick={() => setBoardIdea(idea)}
                >
                  <Shapes size={13} />
                </Button>
              </div>
              <div style={{ display: 'flex', gap: 2 }}>
                <Button
                  variant="ghost"
                  aria-label="编辑想法"
                  onClick={() => {
                    setEdit(idea);
                    setContent(text(idea, 'content'));
                    setTags(jsonArray(idea, 'tags').join(', '));
                    setAttachments(jsonArray(idea, 'attachment_ids'));
                  }}
                >
                  编辑
                </Button>
                <Button
                  variant="ghost"
                  aria-label="归档想法"
                  onClick={() =>
                    records.update.mutate({
                      id: idea.id,
                      values: {
                        status: text(idea, 'status') === 'archived' ? 'inbox' : 'archived',
                      },
                    })
                  }
                >
                  <Archive size={13} />
                </Button>
                <Button
                  variant="ghost"
                  aria-label="删除想法"
                  onClick={async () => {
                    const targetId = idea.id;
                    if (
                      await confirmDialog({
                        title: '删除想法',
                        description: '将这条想法移入回收站？',
                        confirmLabel: '移入回收站',
                        variant: 'danger',
                      })
                    )
                      records.remove.mutate(targetId);
                  }}
                >
                  <Trash2 size={13} />
                </Button>
              </div>
            </footer>
          </article>
        ))}
      </div>
      {!rows.length && !records.isPending && (
        <Empty title="灵感会在这里汇集" description="写下第一条想法，从一个小小的念头开始。" />
      )}
      <Dialog
        open={!!boardIdea}
        onOpenChange={(v) => {
          if (!v) setBoardIdea(null);
        }}
        title="选择白板"
        description="将在白板中添加指向这条想法的资源卡片。"
      >
        {boards.rows.map((board) => (
          <Button
            variant="ghost"
            className="record-card"
            key={board.id}
            onClick={() => boardIdea && convert(boardIdea, 'whiteboard', board.id)}
          >
            <strong>{text(board, 'title')}</strong>
          </Button>
        ))}
        {!boards.rows.length && (
          <Empty
            title="还没有白板"
            action={
              <Button onClick={() => boardIdea && convert(boardIdea, 'whiteboard')}>
                新建白板并加入
              </Button>
            }
          />
        )}
      </Dialog>
    </>
  );
}

function IdeaImages({ ids, onRemove }: { ids: string[]; onRemove?: (id: string) => void }) {
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
      {ids.map((id) => (
        <IdeaImage key={id} id={id} onRemove={onRemove} />
      ))}
    </div>
  );
}
function IdeaImage({ id, onRemove }: { id: string; onRemove?: (id: string) => void }) {
  const image = useQuery({
    queryKey: ['attachments', 'official.ideas', id],
    queryFn: () => call<{ dataUrl: string }>('attachment_read', { pluginId: 'official.ideas', id }),
    staleTime: Infinity,
    retry: 1,
  });
  return (
    <figure style={{ margin: 0, position: 'relative' }}>
      {image.data ? (
        <img
          src={image.data.dataUrl}
          alt="收集的图片"
          loading="lazy"
          style={{ maxWidth: '100%', width: 140, height: 100, objectFit: 'cover', borderRadius: 8 }}
        />
      ) : (
        <span className="muted">{image.error ? '图片读取失败' : '正在读取图片…'}</span>
      )}
      {onRemove && (
        <Button variant="ghost" aria-label="移除图片" onClick={() => onRemove(id)}>
          <Trash2 size={12} />
        </Button>
      )}
    </figure>
  );
}
