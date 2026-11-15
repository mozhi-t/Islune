import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import type { JSONContent } from '@tiptap/react';
import {
  ChevronDown,
  Clock3,
  Copy,
  Ellipsis,
  Hash,
  LayoutGrid,
  Menu,
  Pencil,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  Button,
  Empty,
  FloatingMenu,
  FloatingMenuItem,
  FloatingMenuSeparator,
  confirmDialog,
} from '@islune/ui';
import { PageHeader } from '../../components/PageHeader';
import { QueryError } from '../../components/QueryState';
import { call, db, jsonArray, number, text, type Row } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { usePluginOptions } from '../plugins/plugin-management';
import { FragmentEditor, FragmentImages } from './FragmentEditor';
import {
  fragmentPlugin,
  fragmentTrashCountdown,
  fragmentTrashRetentionDays,
  fragmentText,
  readFragment,
  type FragmentDraft,
  type FragmentTag,
} from './fragment-model';
import './fragments.css';

interface FeedPage {
  items: Row[];
  nextCursor: { createdAt: string; id: string } | null;
  trashRetentionDays?: number;
}
export default function Fragments() {
  const client = useQueryClient();
  const notify = useAppStore((s) => s.notify);
  const [params] = useSearchParams();
  const [tag, setTag] = useState<string | null>(null);
  const [trash, setTrash] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [instantTagMotion, setInstantTagMotion] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ row: Row; anchor: HTMLElement } | null>(null);
  const [pending, setPending] = useState(false);
  const [trashNow, setTrashNow] = useState(Date.now);
  useEffect(() => {
    if (!trash) return;
    const update = () => setTrashNow(Date.now());
    update();
    const timer = setInterval(update, 60_000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [trash]);
  const options = usePluginOptions(fragmentPlugin);
  const sort = trash ? 'newest' : options.sort;
  const limit = Number(options.pageSize ?? 50);
  const feed = useInfiniteQuery({
    queryKey: ['records', fragmentPlugin, 'feed', { tag, trash, sort, limit }],
    initialPageParam: null as FeedPage['nextCursor'],
    queryFn: ({ pageParam }) =>
      call<FeedPage>('database_request', {
        pluginId: fragmentPlugin,
        operation: 'fragments.list',
        payload: { tagPath: tag ?? undefined, deletedOnly: trash, cursor: pageParam, limit, sort },
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const tree = useQuery({
    queryKey: ['records', fragmentPlugin, 'tagTree'],
    queryFn: () =>
      call<FragmentTag[]>('database_request', {
        pluginId: fragmentPlugin,
        operation: 'fragments.tagTree',
        payload: {},
      }),
  });
  const retentionDays = Number(options.trashRetentionDays ?? fragmentTrashRetentionDays);
  const targetId = params.get('id');
  const target = useQuery({
    queryKey: ['records', fragmentPlugin, 'target', targetId],
    enabled: !!targetId,
    queryFn: async () => {
      const rows = await db.select(fragmentPlugin, 'items', { where: { id: targetId }, limit: 1 });
      return rows[0] ?? null;
    },
  });
  const rows = [
    ...new Map(
      (feed.data?.pages.flatMap((p) => p.items) ?? []).map((row) => [row.id, row]),
    ).values(),
  ];
  if (target.data && !trash && !tag && !rows.some((row) => row.id === target.data!.id))
    rows.unshift(target.data);
  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (targetId && !focused.current && rows.some((r) => r.id === targetId)) {
      document
        .getElementById(`fragment-${targetId}`)
        ?.scrollIntoView({ block: 'center', behavior: 'instant' });
      focused.current = targetId;
    }
  }, [targetId, rows.length]);
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: ['records'] });
    void client.invalidateQueries({ queryKey: ['search'] });
  };
  async function save(draft: FragmentDraft, separate: boolean, row?: Row) {
    const values = { document: draft.document, attachment_ids: draft.attachmentIds };
    if (row && !separate)
      await db.update(
        fragmentPlugin,
        'items',
        row.id,
        values,
        draft.baseVersion ?? number(row, 'version'),
      );
    else await db.insert(fragmentPlugin, 'items', values);
    if (!row || separate) {
      setTag(null);
      setTrash(false);
    }
    await refresh();
    notify('笔记已保存');
  }
  async function action(operation: 'delete' | 'restore' | 'purge', row: Row) {
    if (pending) return;
    if (
      operation === 'purge' &&
      !(await confirmDialog({
        title: '永久删除笔记',
        description: '永久删除后无法从回收站还原。',
        confirmLabel: '永久删除',
        variant: 'danger',
      }))
    )
      return;
    setPending(true);
    try {
      await call('database_request', {
        pluginId: fragmentPlugin,
        operation,
        payload: { table: 'items', where: { id: row.id } },
      });
      if (editing?.id === row.id) setEditing(null);
      await refresh();
      notify(
        operation === 'restore'
          ? '笔记已还原'
          : operation === 'purge'
            ? '笔记已永久删除'
            : '笔记已移入回收站',
      );
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally {
      setPending(false);
    }
  }
  function select(path: string | null, deleted = false) {
    setTag(path);
    setTrash(deleted);
    setSidebarOpen(false);
    setEditing(null);
  }
  function tagBranch(parentId: string | null): ReactNode {
    return tree.data
      ?.filter((t) => t.parentId === parentId)
      .map((t) => {
        const children = tree.data!.some((c) => c.parentId === t.id);
        const expanded = !collapsed.has(t.id);
        return (
          <li key={t.id}>
            <div className={`fragment-tag-row ${tag === t.path ? 'is-selected' : ''}`}>
              {children ? (
                <Button
                  variant="ghost"
                  className="fragment-tag-toggle"
                  aria-label={`${expanded ? '收起' : '展开'} ${t.path}`}
                  aria-expanded={expanded}
                  aria-controls={`fragment-tag-children-${t.id}`}
                  data-instant={instantTagMotion === t.id}
                  onClick={(event) => {
                    setInstantTagMotion(event.detail === 0 ? t.id : null);
                    setCollapsed((previous) => {
                      const next = new Set(previous);
                      if (next.has(t.id)) next.delete(t.id);
                      else next.add(t.id);
                      return next;
                    });
                  }}
                >
                  <ChevronDown size={14} className="fragment-tag-chevron" />
                </Button>
              ) : (
                <Hash size={15} className="fragment-tag-hash" />
              )}
              <button
                type="button"
                aria-current={tag === t.path ? 'true' : undefined}
                title={`#${t.path}`}
                onClick={() => select(t.path)}
              >
                <span>{t.name}</span>
                <span className="fragment-tag-count">{t.count}</span>
              </button>
            </div>
            {children && (
              <div
                id={`fragment-tag-children-${t.id}`}
                className="fragment-tag-children"
                data-open={expanded}
                data-instant={instantTagMotion === t.id}
                aria-hidden={!expanded}
                inert={!expanded}
              >
                <div className="fragment-tag-children-clip">
                  <ul>{tagBranch(t.id)}</ul>
                </div>
              </div>
            )}
          </li>
        );
      });
  }
  return (
    <>
      <PageHeader title="碎片笔记" />
      <div
        className="fragments-workspace"
        data-density={options.density}
        style={
          {
            '--fragment-font-size': String(options.fontSize ?? 14) + 'px',
            '--fragment-line-height': options.lineHeight ?? 1.8,
          } as React.CSSProperties
        }
      >
        <Button
          className="fragments-mobile-toggle"
          variant="ghost"
          aria-label="切换标签栏"
          aria-expanded={sidebarOpen}
          onClick={() => setSidebarOpen((v) => !v)}
        >
          <Menu size={17} />
          {trash ? '回收站' : tag ? `#${tag}` : '全部笔记'}
        </Button>
        <aside
          className={`fragments-sidebar ${sidebarOpen ? 'is-open' : ''}`}
          aria-label="笔记标签"
        >
          <button
            type="button"
            className={`fragment-view ${!tag && !trash ? 'is-selected' : ''}`}
            aria-current={!tag && !trash ? 'page' : undefined}
            onClick={() => select(null)}
          >
            <LayoutGrid size={16} />
            全部笔记
          </button>
          <div className="fragments-tags-heading">全部标签</div>
          <QueryError error={tree.error} retry={tree.refetch} />
          <ul className="fragments-tag-tree">{tagBranch(null)}</ul>
          {tree.data?.length === 0 && (
            <p className="fragment-tag-hint">
              在正文中输入 # 创建标签
              <br />用 / 建立子标签
            </p>
          )}
          <button
            type="button"
            className={`fragment-view ${trash ? 'is-selected' : ''}`}
            aria-current={trash ? 'page' : undefined}
            onClick={() => select(null, true)}
          >
            <Trash2 size={16} />
            回收站
          </button>
        </aside>
        <section
          className="fragments-feed"
          aria-label={trash ? '回收站笔记' : tag ? `标签 ${tag} 的笔记` : '全部笔记'}
        >
          {trash ? (
            <div>
              <div className="fragments-view-title">回收站</div>
              <p className="fragment-trash-policy">
                新移入的笔记将在回收站保留 {retentionDays} 天。
              </p>
            </div>
          ) : (
            <FragmentEditor
              draftKey="draft.fragments.new"
              placeholder={String(options.placeholder ?? '现在的想法是…')}
              submitShortcut={options.submitShortcut !== false}
              tags={tree.data ?? []}
              onSave={(draft, separate) => save(draft, separate)}
            />
          )}
          {!trash && tag && (
            <div className="fragments-view-title">
              <Hash size={15} />
              {tag}
            </div>
          )}
          <QueryError error={feed.error} retry={feed.refetch} />
          {feed.isPending && (
            <div className="fragment-loading" role="status">
              正在读取笔记…
            </div>
          )}
          <div className="fragment-card-list">
            {rows.map((row) => (
              <article
                key={row.id}
                id={`fragment-${row.id}`}
                className={`fragment-card ${targetId === row.id ? 'is-target' : ''}`}
              >
                {editing?.id === row.id ? (
                  <FragmentEditor
                    key={`edit-${editing.id}`}
                    initial={{
                      document: readFragment(editing),
                      attachmentIds: jsonArray(editing, 'attachment_ids'),
                      baseVersion: number(editing, 'version'),
                    }}
                    draftKey={`draft.fragments.${row.id}`}
                    tags={tree.data ?? []}
                    editing
                    submitShortcut={options.submitShortcut !== false}
                    focus
                    onSave={(draft, separate) => save(draft, separate, editing)}
                    onCancel={() => setEditing(null)}
                    onReload={() => {
                      setEditing(null);
                      void refresh();
                    }}
                  />
                ) : (
                  <>
                    <header className="fragment-card-header">
                      <div className="fragment-card-meta">
                        <time
                          dateTime={text(row, 'created_at')}
                          title={new Date(text(row, 'created_at')).toLocaleString()}
                        >
                          {formatTime(text(row, 'created_at'))}
                        </time>
                        {trash &&
                          (() => {
                            const countdown = fragmentTrashCountdown(
                              text(row, 'deleted_at'),
                              trashNow,
                              undefined,
                              text(row, 'trash_expires_at'),
                            );
                            return (
                              <time
                                className={`fragment-trash-countdown ${countdown.urgent ? 'is-expiring' : ''}`}
                                dateTime={countdown.expiresAt ?? undefined}
                                title={
                                  countdown.expiresAt
                                    ? `将于 ${new Date(countdown.expiresAt).toLocaleString()} 永久删除`
                                    : undefined
                                }
                              >
                                <Clock3 size={12} aria-hidden="true" />
                                {countdown.label}
                              </time>
                            );
                          })()}
                      </div>
                      <Button
                        variant="ghost"
                        className="fragment-more"
                        aria-label="笔记更多操作"
                        disabled={pending}
                        onClick={(e) => setMenu({ row, anchor: e.currentTarget })}
                      >
                        <Ellipsis size={17} />
                      </Button>
                    </header>
                    <div
                      className="fragment-body"
                      onDoubleClick={(e) => {
                        if (trash || (e.target as HTMLElement).closest('button,a')) return;
                        setEditing(row);
                      }}
                    >
                      <FragmentBody node={readFragment(row).doc} onTag={(path) => select(path)} />
                    </div>
                    <FragmentImages ids={jsonArray(row, 'attachment_ids')} />
                  </>
                )}
              </article>
            ))}
          </div>
          {!rows.length && !feed.isPending && !feed.error && (
            <Empty
              title={trash ? '回收站是空的' : tag ? '这个标签下还没有笔记' : '记下此刻的想法'}
              description={
                trash ? '删除的笔记会显示在这里。' : '一句话、一张图片，或一个尚未成形的念头。'
              }
            />
          )}
          {feed.hasNextPage && (
            <Button
              className="fragment-load-more"
              busy={feed.isFetchingNextPage}
              onClick={() => void feed.fetchNextPage()}
            >
              加载更多
            </Button>
          )}
        </section>
      </div>
      <FloatingMenu
        open={!!menu}
        onOpenChange={(v) => {
          if (!v) setMenu(null);
        }}
        anchor={menu?.anchor ?? null}
        placement="bottom-end"
        label="笔记操作"
      >
        {!trash && (
          <FloatingMenuItem
            onSelect={() => {
              if (menu) setEditing(menu.row);
            }}
          >
            <Pencil size={15} />
            编辑
          </FloatingMenuItem>
        )}
        <FloatingMenuItem
          onSelect={() => {
            if (menu)
              void navigator.clipboard
                .writeText(fragmentText(readFragment(menu.row).doc))
                .then(() => notify('已复制笔记'))
                .catch((e) => notify(e.message, 'error'));
          }}
        >
          <Copy size={15} />
          复制
        </FloatingMenuItem>
        {trash && (
          <FloatingMenuItem
            onSelect={() => {
              if (menu) void action('restore', menu.row);
            }}
          >
            <RotateCcw size={15} />
            还原
          </FloatingMenuItem>
        )}
        <FloatingMenuSeparator />
        <FloatingMenuItem
          className="fragment-danger"
          onSelect={() => {
            if (menu) void action(trash ? 'purge' : 'delete', menu.row);
          }}
        >
          <Trash2 size={15} />
          {trash ? '永久删除' : '删除'}
        </FloatingMenuItem>
      </FloatingMenu>
    </>
  );
}
function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
export function FragmentBody({
  node,
  onTag,
}: {
  node: JSONContent;
  onTag: (path: string) => void;
}): ReactNode {
  if (node.type === 'text') {
    let content: ReactNode = node.text;
    for (const mark of node.marks ?? [])
      switch (mark.type) {
        case 'bold':
          content = <strong>{content}</strong>;
          break;
        case 'italic':
          content = <em>{content}</em>;
          break;
        case 'underline':
          content = <u>{content}</u>;
          break;
        case 'strike':
          content = <s>{content}</s>;
          break;
        case 'link': {
          const url = String(mark.attrs?.href ?? '');
          if (/^(https?:\/\/|mailto:)/i.test(url))
            content = (
              <a
                href={url}
                onClick={(e) => {
                  e.preventDefault();
                  void call('external_open', { url }).catch((error) =>
                    useAppStore.getState().notify(error.message, 'error'),
                  );
                }}
              >
                {content}
              </a>
            );
          break;
        }
      }
    return content;
  }
  if (node.type === 'fragmentTag')
    return (
      <button
        type="button"
        className="fragment-tag"
        onClick={() => onTag(String(node.attrs?.path))}
      >
        #{node.attrs?.path}
      </button>
    );
  const children = node.content?.map((child, i) => (
    <Fragment key={i}>
      <FragmentBody node={child} onTag={onTag} />
    </Fragment>
  ));
  switch (node.type) {
    case 'paragraph':
      return <p>{children?.length ? children : <br />}</p>;
    case 'bulletList':
      return <ul>{children}</ul>;
    case 'orderedList':
      return <ol start={node.attrs?.start}>{children}</ol>;
    case 'listItem':
      return <li>{children}</li>;
    case 'blockquote':
      return <blockquote>{children}</blockquote>;
    case 'hardBreak':
      return <br />;
    default:
      return <>{children}</>;
  }
}
