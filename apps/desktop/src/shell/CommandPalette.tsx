import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { Command, FileText, LayoutGrid, Plus, Search, Settings2 } from 'lucide-react';
import { Button, Dialog } from '@islune/ui';
import type {
  PluginContribution,
  PluginContributions,
  SearchResponse,
  SearchResult,
} from '@workspace/plugin-protocol';
import { call, db } from '../services/core';
import { useAppStore } from '../stores/app';
import { navigation } from '../app/App';
import { pluginPagePath } from '../components/PluginContributions';

export function CommandPalette() {
  const store = useAppStore();
  const client = useQueryClient();
  const navigate = useNavigate();
  const root = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(search), 180);
    return () => clearTimeout(id);
  }, [search]);
  const registry = useQuery({
    queryKey: ['plugin-contributions'],
    queryFn: () => call<PluginContributions>('plugin_contributions'),
    enabled: store.commandOpen,
    retry: false,
  });
  const results = useQuery({
    queryKey: ['search', debounced],
    queryFn: () => call<SearchResponse>('search_all', { query: debounced }),
    enabled: store.commandOpen && !!debounced.trim(),
    retry: false,
  });
  const matches = (item: PluginContribution) =>
    !item.pluginId.startsWith('official.') &&
    `${item.name} ${item.description ?? ''} ${item.pluginId}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase());
  const commands = (registry.data?.commands ?? []).filter(matches);
  const pages = [...(registry.data?.pages ?? []), ...(registry.data?.settings ?? [])].filter(
    matches,
  );
  const settingsIds = new Set(
    (registry.data?.settings ?? []).map((item) => `${item.pluginId}:${item.id}`),
  );
  function go(path: string, state?: unknown) {
    navigate(path, { state });
    store.setCommand(false);
    setSearch('');
    setError(null);
  }
  async function execute(command: PluginContribution) {
    if (!command.entrypoint || busy) return;
    setBusy(`${command.pluginId}:${command.id}`);
    setError(null);
    try {
      await call('plugin_invoke', {
        id: command.pluginId,
        entrypoint: command.entrypoint,
        payload: null,
      });
      await Promise.all(
        ['records', 'search', 'plugin-widget', 'notifications'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
      store.notify(`已执行：${command.name}`);
      store.setCommand(false);
      setSearch('');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '插件命令执行失败';
      setError(message);
      store.notify(message, 'error');
    } finally {
      setBusy(null);
    }
  }
  function openResult(result: SearchResult) {
    if (result.pageId) {
      go(pluginPagePath(result.pluginId, result.pageId), {
        pluginPayload: result.payload ?? { resourceId: result.id },
      });
      return;
    }
    const target = navigation.find((item) => item.plugin === result.pluginId);
    if (target) go(`${target.path}?id=${encodeURIComponent(result.id)}`);
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(event.key)) return;
    const items = [
      ...(root.current?.querySelectorAll<HTMLButtonElement>(
        'button.command-result:not(:disabled)',
      ) ?? []),
    ];
    if (!items.length) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Enter') {
      if (current < 0 && document.activeElement?.tagName === 'INPUT') {
        event.preventDefault();
        items[0].click();
      }
      return;
    }
    if (
      (event.key === 'Home' || event.key === 'End') &&
      document.activeElement?.tagName === 'INPUT'
    )
      return;
    event.preventDefault();
    const index =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : current < 0
            ? event.key === 'ArrowDown'
              ? 0
              : items.length - 1
            : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[index].focus();
  }
  return (
    <Dialog
      open={store.commandOpen}
      onOpenChange={store.setCommand}
      title="搜索与命令"
      description="搜索你的内容，执行插件命令，或跳转到常用工具。"
    >
      <div ref={root} onKeyDown={keyboard}>
        <div className="search-input">
          <Search size={18} />
          <input
            autoFocus
            maxLength={170}
            placeholder="搜索笔记、任务、想法……"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <kbd className="muted">Esc</kbd>
        </div>
        <div className="command-results" aria-busy={!!busy}>
          {!search && (
            <button
              className="command-result"
              onClick={() => {
                store.setCommand(false);
                store.setCapture(true);
              }}
            >
              <Plus size={17} />
              <div>
                快速新建<small>笔记、任务或碎片想法</small>
              </div>
            </button>
          )}
          {navigation
            .filter((n) => !search || n.title.includes(search))
            .map((n) => (
              <button key={n.path} className="command-result" onClick={() => go(n.path)}>
                <n.icon size={17} />
                <div>
                  {n.title}
                  <small>打开页面</small>
                </div>
              </button>
            ))}
          {commands.map((command) => (
            <button
              key={`command:${command.pluginId}:${command.id}`}
              className="command-result"
              disabled={!!busy || !command.entrypoint}
              onClick={() => void execute(command)}
            >
              <Command size={17} />
              <div>
                {command.name}
                <small>
                  {command.pluginId} ·{' '}
                  {busy === `${command.pluginId}:${command.id}`
                    ? '正在执行…'
                    : command.description || '插件命令'}
                </small>
              </div>
              {command.shortcut && <kbd>{command.shortcut}</kbd>}
            </button>
          ))}
          {pages.map((page) => {
            const setting = settingsIds.has(`${page.pluginId}:${page.id}`);
            const Icon = setting ? Settings2 : LayoutGrid;
            return (
              <button
                key={`page:${page.pluginId}:${page.id}`}
                className="command-result"
                onClick={() => go(pluginPagePath(page.pluginId, page.id))}
              >
                <Icon size={17} />
                <div>
                  {page.name}
                  <small>
                    {page.pluginId} · {setting ? '插件设置' : '插件页面'}
                  </small>
                </div>
              </button>
            );
          })}
          {results.data?.results.map((result) => (
            <button
              key={`result:${result.pluginId}:${result.providerId ?? result.resourceType}:${result.id}`}
              className="command-result"
              onClick={() => openResult(result)}
            >
              <FileText size={16} />
              <div>
                {result.title || '未命名'}
                <small>{result.excerpt || result.pluginId}</small>
              </div>
            </button>
          ))}
          {results.isFetching && (
            <p className="muted" style={{ padding: 12 }} role="status">
              正在搜索…
            </p>
          )}
          {(results.error || error) && (
            <p className="muted" style={{ padding: 12 }} role="alert">
              {error || results.error?.message}
            </p>
          )}
          {registry.error && (
            <p className="muted" style={{ padding: 12 }}>
              插件贡献暂时不可用：{registry.error.message}
            </p>
          )}
          {!!results.data?.failures.length && (
            <div className="muted" style={{ padding: 12 }} role="status">
              <p>部分插件搜索未完成，其他结果仍可使用。</p>
              <details>
                <summary>查看详情</summary>
                {results.data.failures.map((item) => (
                  <p key={`${item.pluginId}:${item.providerId}`}>
                    {item.pluginId} · {item.message}
                  </p>
                ))}
              </details>
              <Button
                variant="ghost"
                onClick={() => void results.refetch()}
                disabled={results.isFetching}
              >
                重试搜索
              </Button>
            </div>
          )}
          {search &&
            results.isSuccess &&
            !results.data.results.length &&
            !commands.length &&
            !pages.length && (
              <p className="muted" style={{ padding: 12 }}>
                没有找到相关内容
              </p>
            )}
        </div>
      </div>
    </Dialog>
  );
}
export function QuickCapture() {
  const store = useAppStore();
  const client = useQueryClient();
  const [target, setTarget] = useState('ideas');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!content.trim()) return;
    setBusy(true);
    try {
      if (target === 'notes')
        await db.insert('official.notes', 'documents', {
          title: content.split('\n')[0].slice(0, 100),
          content: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: content }] }],
          },
          plain_text: content,
        });
      else if (target === 'tasks')
        await db.insert('official.calendar', 'tasks', { title: content.trim() });
      else
        await db.insert('official.ideas', 'items', {
          content: content.trim(),
          url: /^https?:\/\//.test(content.trim()) ? content.trim() : '',
          status: 'inbox',
        });
      await client.invalidateQueries({ queryKey: ['records'] });
      setContent('');
      store.setCapture(false);
      store.notify('已收集，灵感不会走丢');
    } catch (e) {
      store.notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={store.captureOpen}
      onOpenChange={store.setCapture}
      title="捕捉这一刻"
      description="先记下来，稍后再整理。Ctrl + Enter 保存。"
    >
      <textarea
        autoFocus
        placeholder="此刻，你在想什么？"
        value={content}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void save();
        }}
      />
      <div className="form-actions">
        <select
          style={{ width: 150, marginRight: 'auto' }}
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        >
          <option value="ideas">碎片想法</option>
          <option value="tasks">待办任务</option>
          <option value="notes">笔记</option>
        </select>
        <Button variant="primary" busy={busy} disabled={!content.trim()} onClick={save}>
          保存
          <Command size={12} />
        </Button>
      </div>
    </Dialog>
  );
}
