import type { CSSProperties } from 'react';
import { Select } from '@islune/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { EditorContent, Extension, Mark, mergeAttributes, useEditor } from '@tiptap/react';
import { Plugin } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import { TextStyle, Color } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import { NoteSuperscript, NoteSubscript } from './NoteScriptMarks';
import { NoteTextAlign } from './NoteTextAlign';
import { TableKit } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  History,
  RotateCcw,
} from 'lucide-react';
import { Button, Empty, Switch, Input, Typography } from '@islune/ui';
import { db } from '../../services/core';
import AttachmentImage from './AttachmentImage';
import { NoteBlocks, noteNodeTypes } from './NoteBlocks';
import { noteToEditor } from './note-format';
import {
  groupHistory,
  historyComparison,
  historyDifference,
  summaryText,
  type HistoryEvent,
} from './note-history';

const HistoryInline = Mark.create({
  name: 'historyInline',
  addAttributes: () => ({ change: { default: 'add' } }),
  parseHTML: () => [{ tag: 'span[data-history-inline]' }],
  renderHTML: ({ HTMLAttributes }) => [
    'span',
    mergeAttributes(
      { 'data-history-inline': HTMLAttributes.change },
      {
        title: { add: '新增文字', delete: '删除文字', format: '文字格式更改' }[
          HTMLAttributes.change as 'add'
        ],
      },
    ),
    0,
  ],
});
const HistoryBlocks = Extension.create({
  name: 'historyBlocks',
  addGlobalAttributes: () => [
    { types: noteNodeTypes, attributes: { historyChange: { default: null, rendered: false } } },
  ],
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations(state) {
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.attrs.historyChange)
                decorations.push(
                  Decoration.node(pos, pos + node.nodeSize, {
                    'data-history-change': node.attrs.historyChange,
                    'data-history-block': String(node.attrs.blockId),
                  }),
                );
            });
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },
});
const eventLabel = (event: HistoryEvent) =>
  ({
    create: '创建笔记',
    baseline: '原有内容基线',
    restore: '还原内容',
    merge: '合并同步更改',
    edit: '编辑内容',
  })[event.operation] ?? '早期快照';
const time = (value: string, day = false) =>
  new Intl.DateTimeFormat('zh-CN', {
    ...(day ? ({ month: 'long', day: 'numeric' } as const) : {}),
    hour: '2-digit',
    minute: '2-digit',
    ...(day ? {} : ({ second: '2-digit' } as const)),
  }).format(new Date(value));

export function NoteHistory({
  documentId,
  typography,
  title,
  locked,
  onClose,
  onRestore,
}: {
  documentId: string;
  typography: CSSProperties;
  title: string;
  locked: boolean;
  onClose: () => void;
  onRestore: (revisionId: string) => Promise<void>;
}) {
  const systemReduced = useReducedMotion();
  const [appReduced, setAppReduced] = useState(
    document.documentElement.classList.contains('reduce-motion'),
  );
  useEffect(() => {
    const observer = new MutationObserver(() =>
      setAppReduced(document.documentElement.classList.contains('reduce-motion')),
    );
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);
  const reduced = systemReduced || appReduced;
  const spring = reduced
    ? { duration: 0 }
    : { type: 'spring' as const, duration: 0.25, bounce: 0.2 };
  const [range, setRange] = useState('all');
  const [dates, setDates] = useState({ from: '', to: '' });
  const [applied, setApplied] = useState<{ from?: string; to?: string }>({});
  const [rangeError, setRangeError] = useState('');
  const [selection, setSelection] = useState<{ kind: 'group' | 'event'; id: string } | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showChanges, setShowChanges] = useState(true);
  const [changeIndex, setChangeIndex] = useState(-1);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const [restoreDone, setRestoreDone] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const query = useInfiniteQuery({
    queryKey: ['notes-history', documentId, applied],
    initialPageParam: null as { time: string; id: string; version: number } | null,
    queryFn: ({ pageParam }) => db.noteHistory({ documentId, ...applied, cursor: pageParam }),
    getNextPageParam: (page) => page.cursor ?? undefined,
  });
  const events = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const groups = useMemo(() => groupHistory(events), [events]);
  const selected = selection ?? (groups[0] ? { kind: 'group' as const, id: groups[0].id } : null);
  const group = groups.find(
    (g) =>
      g.id === selected?.id ||
      (selected?.kind === 'group' && g.events.some((e) => e.id === selected.id)),
  );
  const completing = selected?.kind === 'group' && group === groups.at(-1) && !!query.hasNextPage;
  useEffect(() => {
    if (completing && !query.isFetching && !query.isError) void query.fetchNextPage();
  }, [completing, events.length, query.isFetching, query.isError, query.fetchNextPage]);
  useEffect(() => {
    if (selected?.kind !== 'event') return;
    const parent = groups.find((g) => g.events.some((e) => e.id === selected.id));
    if (parent)
      setExpanded((previous) =>
        previous.has(parent.id) ? previous : new Set([...previous, parent.id]),
      );
  }, [groups, selected?.kind, selected?.id]);
  const selectedEvents =
    selected?.kind === 'group'
      ? (group?.events ?? [])
      : events.filter((e) => e.id === selected?.id);
  const newest = selectedEvents[0],
    oldest = selectedEvents.at(-1);
  const comparison = useQuery({
    queryKey: ['notes-history-detail', documentId, oldest?.id, newest?.id],
    enabled: !!oldest && !!newest && !completing,
    queryFn: async () => {
      const first = await db.noteHistoryDetail(documentId, oldest!.id);
      const last =
        oldest!.id === newest!.id ? first : await db.noteHistoryDetail(documentId, newest!.id);
      return historyComparison(first, last, documentId);
    },
  });
  const difference = useMemo(
    () =>
      comparison.data ? historyDifference(comparison.data.before, comparison.data.after) : null,
    [comparison.data],
  );
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        link: {
          protocols: ['islune'],
          openOnClick: true,
          HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' },
        },
      }),
      AttachmentImage,
      TableKit,
      TaskList,
      TaskItem.configure({ nested: true }),
      NoteBlocks,
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      NoteSuperscript,
      NoteSubscript,
      NoteTextAlign,
      HistoryInline,
      HistoryBlocks,
    ],
    content: { type: 'doc', content: [{ type: 'paragraph' }] },
    editable: false,
    editorProps: { attributes: { 'aria-label': '历史正文预览', role: 'document', tabindex: '-1' } },
  });
  useEffect(() => {
    if (editor && comparison.data && difference)
      editor.commands.setContent(
        showChanges ? difference.json : noteToEditor(comparison.data.after, documentId),
        { emitUpdate: false },
      );
    setChangeIndex(-1);
    panel.current?.querySelector('.notes-history-preview')?.scrollTo({ top: 0 });
  }, [editor, comparison.data, difference, documentId, showChanges]);
  useEffect(() => {
    panel.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }, []);
  function choose(kind: 'group' | 'event', id: string) {
    setSelection({ kind, id });
    setRestoreError('');
    setRestoreDone(false);
  }
  function filter(value: string) {
    setRange(value);
    setRangeError('');
    setRestoreError('');
    setRestoreDone(false);
    if (value !== 'custom') {
      setApplied(
        value === 'all'
          ? {}
          : { from: new Date(Date.now() - Number(value) * 86400000).toISOString() },
      );
      setSelection(null);
      setExpanded(new Set());
    }
  }
  function applyRange() {
    const from = dates.from ? new Date(dates.from) : null,
      to = dates.to ? new Date(dates.to) : null;
    if (
      (!from && !to) ||
      (from && !Number.isFinite(+from)) ||
      (to && !Number.isFinite(+to)) ||
      (from && to && from > to)
    ) {
      setRangeError('请选择有效时间，开始时间不能晚于结束时间');
      return;
    }
    setRangeError('');
    setRestoreError('');
    setRestoreDone(false);
    setApplied({
      ...(from ? { from: from.toISOString() } : {}),
      ...(to ? { to: to.toISOString() } : {}),
    });
    setSelection(null);
    setExpanded(new Set());
  }
  function jump(direction: number) {
    if (!difference?.changes.length) return;
    const index = Math.max(0, Math.min(difference.changes.length - 1, changeIndex + direction));
    setChangeIndex(index);
    const change = difference.changes[index];
    const id = change.kind === 'delete' ? `history-deleted:${change.id}` : change.id;
    const node = Array.from(
      panel.current?.querySelectorAll<HTMLElement>('[data-history-block]') ?? [],
    ).find((el) => el.dataset.historyBlock === id);
    node?.scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
    panel.current
      ?.querySelectorAll('.is-history-focus')
      .forEach((el) => el.classList.remove('is-history-focus'));
    node?.classList.add('is-history-focus');
  }
  async function restore() {
    if (locked || restoring || completing || !newest || !comparison.data || restoreDone) return;
    setRestoring(true);
    setRestoreError('');
    setSelection({ kind: 'event', id: newest.id });
    try {
      await onRestore(newest.id);
      setRestoreDone(true);
    } catch (error) {
      setRestoreError((error as Error).message);
    } finally {
      setRestoring(false);
    }
  }
  return (
    <motion.section
      ref={panel}
      className="notes-history"
      style={typography}
      aria-label="笔记历史记录"
      initial={{ opacity: 0, transform: reduced ? 'none' : 'translateX(16px) scale(.985)' }}
      animate={{ opacity: 1, transform: 'translateX(0) scale(1)' }}
      exit={{
        opacity: 0,
        transform: reduced ? 'none' : 'translateX(12px) scale(.99)',
        transition: { duration: reduced ? 0 : 0.15 },
      }}
      transition={spring}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !restoring) {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="notes-history-topbar">
        <Button variant="ghost" disabled={restoring} onClick={onClose}>
          <ArrowLeft size={16} />
          返回笔记
        </Button>
        <span className="notes-history-document-name">{title || '未命名笔记'}</span>
        <div className="notes-history-navigation" aria-label="浏览更改">
          <span>
            {difference?.changes.length
              ? `更改 ${changeIndex < 0 ? '—' : changeIndex + 1} / ${difference.changes.length}`
              : '无可标注更改'}
          </span>
          <Button
            variant="ghost"
            aria-label="上一处更改"
            disabled={!showChanges || changeIndex <= 0}
            onClick={() => jump(-1)}
          >
            <ChevronLeft size={16} />
          </Button>
          <Button
            variant="ghost"
            aria-label="下一处更改"
            disabled={
              !showChanges ||
              !difference?.changes.length ||
              changeIndex >= difference.changes.length - 1
            }
            onClick={() => jump(1)}
          >
            <ChevronRight size={16} />
          </Button>
        </div>
      </header>
      <div
        className="notes-history-preview"
        aria-busy={comparison.isFetching || query.isPending || completing}
      >
        {query.isError || comparison.isError ? (
          <Empty
            title="历史记录读取失败"
            description={(query.error ?? comparison.error)?.message}
            action={
              <Button onClick={() => void (query.isError ? query.refetch() : comparison.refetch())}>
                重试
              </Button>
            }
          />
        ) : query.isPending || completing || (newest && comparison.isPending) ? (
          <div className="notes-history-loading" role="status">
            <Clock3 size={22} />
            {completing ? '正在补全这个时段的更改记录…' : '正在读取历史内容…'}
          </div>
        ) : !events.length ? (
          <Empty
            title="这段时间没有更改记录"
            description="尝试扩大时间范围，保存正文时会自动记录更改。"
          />
        ) : (
          comparison.data && (
            <>
              <div className="notes-history-context">
                <span>
                  {selected?.kind === 'group'
                    ? `${time(oldest!.created_at, true)} — ${time(newest!.created_at)}`
                    : time(newest!.created_at, true)}
                </span>
                <strong>
                  {selected?.kind === 'group'
                    ? `${selectedEvents.length} 次保存的综合更改`
                    : eventLabel(newest!)}
                </strong>
                <span>{difference ? summaryText(difference.summary) : ''}</span>
                {comparison.data.legacy && (
                  <small>早期记录仅保留内容快照；缺少修改前后数据的部分无法标注单次增删。</small>
                )}
              </div>
              <motion.div
                key={`${oldest?.id}:${newest?.id}`}
                className="notes-history-paper"
                initial={{
                  opacity: reduced ? 1 : 0,
                  transform: reduced ? 'none' : 'translateY(6px)',
                }}
                animate={{ opacity: 1, transform: 'translateY(0)' }}
                transition={{ duration: reduced ? 0 : 0.15, ease: 'easeOut' }}
              >
                <h1>{title || '未命名笔记'}</h1>
                <Typography.Prose className="notes-prose">
                  <EditorContent editor={editor} />
                </Typography.Prose>
              </motion.div>
            </>
          )
        )}
      </div>
      <aside className="notes-history-sidebar" aria-label="历史更改列表">
        <div className="notes-history-sidebar-heading">
          <h2>
            <History size={17} />
            历史记录
          </h2>
          <Button
            variant="primary"
            disabled={
              locked ||
              restoring ||
              completing ||
              restoreDone ||
              !comparison.data ||
              comparison.isFetching ||
              query.isError
            }
            title={locked ? '请返回笔记解锁后还原' : '只还原正文，保留当前标题、分组与其他设置'}
            onClick={() => void restore()}
          >
            <RotateCcw size={14} />
            {restoring ? '正在还原…' : restoreDone ? '已还原' : '还原此历史记录'}
          </Button>
        </div>
        <div className="notes-history-filters">
          <label>
            时间范围
            <Select
              aria-label="历史时间范围"
              value={range}
              disabled={restoring}
              onChange={(e) => filter(e.target.value)}
            >
              <option value="all">全部时间</option>
              <option value="1">最近 24 小时</option>
              <option value="7">最近 7 天</option>
              <option value="30">最近 30 天</option>
              <option value="custom">自定义时间</option>
            </Select>
          </label>
          <AnimatePresence initial={false}>
            {range === 'custom' && (
              <motion.div
                className="notes-history-date-range"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={spring}
              >
                <label>
                  开始
                  <Input
                    type="datetime-local"
                    aria-label="历史开始时间"
                    value={dates.from}
                    onChange={(e) => setDates((v) => ({ ...v, from: e.target.value }))}
                  />
                </label>
                <label>
                  结束
                  <Input
                    type="datetime-local"
                    aria-label="历史结束时间"
                    value={dates.to}
                    onChange={(e) => setDates((v) => ({ ...v, to: e.target.value }))}
                  />
                </label>
                <Button disabled={restoring} onClick={applyRange}>
                  应用时间范围
                </Button>
              </motion.div>
            )}
          </AnimatePresence>
          {rangeError && (
            <p className="notes-history-error" role="alert">
              {rangeError}
            </p>
          )}
        </div>
        <div className="notes-history-events" aria-busy={query.isFetching}>
          {groups.map((g, index) => {
            const open = expanded.has(g.id);
            const active = selected?.kind === 'group' && group?.id === g.id;
            const sum = g.events.reduce(
              (s, e) => ({
                added: s.added + (e.summary.added ?? 0),
                deleted: s.deleted + (e.summary.deleted ?? 0),
                modified: s.modified + (e.summary.modified ?? 0),
                moved: s.moved + (e.summary.moved ?? 0),
              }),
              { added: 0, deleted: 0, modified: 0, moved: 0 },
            );
            return (
              <section className="notes-history-session" key={g.id}>
                {(index === 0 || groups[index - 1].day !== g.day) && (
                  <h3>
                    {new Intl.DateTimeFormat('zh-CN', {
                      year: 'numeric',
                      month: 'long',
                      day: 'numeric',
                    }).format(new Date(g.events[0].created_at))}
                  </h3>
                )}
                <div className={`notes-history-session-row ${active ? 'is-selected' : ''}`}>
                  {active && (
                    <motion.span
                      className="notes-history-active"
                      layoutId="notes-history-active"
                      transition={spring}
                    />
                  )}
                  <Button
                    variant="ghost"
                    aria-label={`${open ? '收起' : '展开'} ${time(g.events[0].created_at)} 的详细事件`}
                    aria-expanded={open}
                    onClick={() =>
                      setExpanded((v) => {
                        const n = new Set(v);
                        if (n.has(g.id)) n.delete(g.id);
                        else n.add(g.id);
                        return n;
                      })
                    }
                  >
                    <ChevronDown
                      size={15}
                      style={{
                        transform: open ? 'rotate(0deg)' : 'rotate(-90deg)',
                        transition: reduced ? 'none' : 'transform 150ms var(--ease-out, ease-out)',
                      }}
                    />
                  </Button>
                  <Button
                    variant="ghost"
                    className="notes-history-session-select"
                    aria-pressed={active}
                    onClick={() => choose('group', g.id)}
                    disabled={restoring}
                  >
                    <strong>
                      {time(g.events.at(-1)!.created_at)} — {time(g.events[0].created_at)}
                    </strong>
                    <span>
                      {g.events.length} 次更改 · {summaryText(sum)}
                    </span>
                  </Button>
                </div>
                <AnimatePresence initial={false}>
                  {open && (
                    <motion.div
                      className="notes-history-session-children"
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={spring}
                    >
                      {g.events.map((e) => (
                        <Button
                          variant="ghost"
                          key={e.id}
                          className={`notes-history-event ${selected?.kind === 'event' && selected.id === e.id ? 'is-selected' : ''}`}
                          aria-pressed={selected?.kind === 'event' && selected.id === e.id}
                          disabled={restoring}
                          onClick={() => choose('event', e.id)}
                        >
                          <span className="notes-history-event-dot" />
                          <strong>
                            {time(e.created_at)} · {eventLabel(e)}
                          </strong>
                          <span>{summaryText(e.summary)}</span>
                        </Button>
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>
              </section>
            );
          })}
          {query.hasNextPage && (
            <Button
              className="notes-history-load-more"
              disabled={query.isFetchingNextPage || restoring}
              onClick={() => void query.fetchNextPage()}
            >
              {query.isFetchingNextPage ? '正在加载…' : '加载更多历史记录'}
            </Button>
          )}
          {!events.length && !query.isPending && (
            <p className="notes-history-list-empty">暂无记录</p>
          )}
        </div>
        <footer className="notes-history-footer">
          <label>
            显示更改
            <Switch checked={showChanges} onChange={(e) => setShowChanges(e.target.checked)} />
          </label>
          <div className="notes-history-legend">
            <span data-kind="add">新增</span>
            <span data-kind="delete">删除</span>
            <span data-kind="modify">格式 / 结构</span>
          </div>
          <p>还原只恢复正文，并保存为一次新的更改。{locked ? '当前笔记已锁定。' : ''}</p>
          {restoreError && (
            <p className="notes-history-error" role="alert">
              {restoreError}
            </p>
          )}
          <span role="status">{restoreDone ? '正文已还原并保存，可返回笔记继续编辑。' : ''}</span>
        </footer>
      </aside>
    </motion.section>
  );
}
