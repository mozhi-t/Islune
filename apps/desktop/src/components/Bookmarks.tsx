import { useEffect, useState } from 'react';
import { useLocation, Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Pencil, Star, X } from 'lucide-react';
import { Button, Dialog, DialogFooter, Field, Input, NavigationItem } from '@islune/ui';
import { bookmarks, bookmarkPath, type Bookmark } from '../services/bookmarks';
import { useAppStore } from '../stores/app';
import './bookmarks.css';

const queryKey = ['bookmarks'] as const;
function useBookmarks() {
  return useQuery({ queryKey, queryFn: bookmarks.load });
}

function BookmarkEditor({
  bookmark,
  saved,
  close,
}: {
  bookmark: Bookmark;
  saved: boolean;
  close: () => void;
}) {
  const [title, setTitle] = useState(bookmark.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const client = useQueryClient();
  const notify = useAppStore((s) => s.notify);
  async function persist(remove = false) {
    setBusy(true);
    setError('');
    try {
      const entries = remove
        ? await bookmarks.remove(bookmark.path)
        : await bookmarks.save(bookmark.path, title);
      client.setQueryData(queryKey, entries);
      notify(remove ? '已移除收藏' : saved ? '收藏名称已保存' : '已加入收藏');
      close();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title={saved ? '编辑收藏' : '收藏当前页面'}
      description="收藏会保存页面位置，包括当前打开的具体资源。"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void persist();
        }}
      >
        <Field label="收藏名称" hint="最多 120 个字符，可按自己的习惯命名。">
          <Input
            autoFocus
            required
            maxLength={120}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            aria-label="收藏名称"
          />
        </Field>
        <p className="bookmark-destination">{bookmark.path}</p>
        {error && (
          <p role="alert" className="bookmark-error">
            {error}
          </p>
        )}
        <DialogFooter>
          {saved && (
            <Button
              type="button"
              variant="danger"
              disabled={busy}
              onClick={() => void persist(true)}
            >
              移除收藏
            </Button>
          )}
          <Button type="button" disabled={busy} onClick={close}>
            取消
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!title.trim()}>
            保存收藏
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

export function PageBookmarkToggle({ title }: { title: string }) {
  const location = useLocation();
  const query = useBookmarks();
  const [editing, setEditing] = useState<Bookmark | null>(null);
  const path = bookmarkPath(`${location.pathname}${location.search}`);
  const existing = query.data?.find((item) => item.path === path);
  const resourceId = new URLSearchParams(location.search).get('id');
  const defaultTitle = location.pathname.startsWith('/plugin/') ? '插件页面' : title;
  return (
    <>
      <Button
        variant="ghost"
        className={`bookmark-toggle${existing ? ' is-saved' : ''}`}
        aria-label={existing ? '编辑当前收藏' : '收藏当前页面'}
        title={existing ? `编辑收藏：${existing.title}` : '收藏当前页面'}
        disabled={!path || query.isPending}
        onClick={() =>
          path &&
          setEditing(
            existing ?? {
              path,
              title: resourceId ? `${defaultTitle} · ${resourceId.slice(0, 24)}` : defaultTitle,
            },
          )
        }
      >
        <Star size={16} fill={existing ? 'currentColor' : 'none'} />
      </Button>
      {editing && (
        <BookmarkEditor
          key={editing.path}
          bookmark={editing}
          saved={Boolean(existing)}
          close={() => setEditing(null)}
        />
      )}
    </>
  );
}

export function BookmarksSidebar({ title }: { title: string }) {
  const location = useLocation();
  const query = useBookmarks();
  const client = useQueryClient();
  const notify = useAppStore((s) => s.notify);
  const [editing, setEditing] = useState<Bookmark | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const current = bookmarkPath(`${location.pathname}${location.search}`);
  useEffect(() => {
    if (!isTauri()) return;
    const unlisten = listen('data-changed', () => {
      void client.invalidateQueries({ queryKey });
    });
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, [client]);
  async function remove(bookmark: Bookmark) {
    setRemoving(bookmark.path);
    try {
      client.setQueryData(queryKey, await bookmarks.remove(bookmark.path));
      notify('已移除收藏');
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setRemoving(null);
    }
  }
  return (
    <>
      <NavigationItem
        className="rail-button"
        aria-label="收藏入口"
        title="我的收藏"
        onClick={() => setOpen(true)}
      >
        <Star size={20} />
      </NavigationItem>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="我的收藏"
        description="常用页面与具体资源，都在这里。"
      >
        <div className="bookmarks-current">
          <div>
            <strong>当前页面</strong>
            <p>{title}</p>
          </div>
          <PageBookmarkToggle title={title} />
        </div>
        <section className="bookmarks-list" aria-label="已收藏的页面">
          {query.isPending ? (
            <p className="sidebar-bookmarks-status">正在读取收藏…</p>
          ) : query.error ? (
            <Button
              variant="ghost"
              className="sidebar-bookmarks-status bookmark-retry"
              title={query.error.message}
              onClick={() => void query.refetch()}
            >
              收藏暂时不可用，点击重试
            </Button>
          ) : query.data?.length ? (
            query.data.map((bookmark) => (
              <div className="bookmark-row" key={bookmark.path}>
                <Link
                  to={bookmark.path}
                  title={bookmark.title}
                  aria-label={`打开收藏：${bookmark.title}`}
                  aria-current={current === bookmark.path ? 'page' : undefined}
                  className={`bookmark-link${current === bookmark.path ? ' active' : ''}`}
                  onClick={() => setOpen(false)}
                >
                  <Star size={16} />
                  <span>{bookmark.title}</span>
                </Link>
                <div className="bookmark-row-actions">
                  <Button
                    variant="ghost"
                    type="button"
                    aria-label={`重命名收藏：${bookmark.title}`}
                    title="重命名"
                    onClick={() => setEditing(bookmark)}
                  >
                    <Pencil size={12} />
                  </Button>
                  <Button
                    variant="ghost"
                    type="button"
                    aria-label={`移除收藏：${bookmark.title}`}
                    title="移除收藏"
                    disabled={Boolean(removing)}
                    onClick={() => void remove(bookmark)}
                  >
                    <X size={13} />
                  </Button>
                </div>
              </div>
            ))
          ) : (
            <p className="sidebar-bookmarks-status">还没有收藏，点击上方星标收藏当前页面。</p>
          )}
        </section>
        {editing && (
          <BookmarkEditor
            key={editing.path}
            bookmark={editing}
            saved
            close={() => setEditing(null)}
          />
        )}
      </Dialog>
    </>
  );
}
