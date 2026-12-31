import {
  Button,
  Dialog,
  DialogFooter,
  Kbd,
  Modal,
  SearchField,
  Select,
  Textarea,
} from '@islune/ui';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { Command, FileText, LayoutGrid, Plus, Settings2, X, type LucideIcon } from 'lucide-react';
import { resolveIcon } from '@islune/ui/icons';
import type {
  PluginContribution,
  PluginContributions,
  SearchResponse,
  SearchResult,
} from '@islune/plugin-protocol';
import { call, type PluginInfo } from '../services/core';
import { useAppStore } from '../stores/app';
import { PanelTour } from '../app/onboarding/PanelTour';
import { useNavigation } from '../plugin-system/registry';
import { pluginPagePath } from '../components/PluginContributions';
import { pluginManagementPath } from '../pages/plugins/plugin-management';
import { useDesktopPreferences } from './appearance';

function CommandGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="command-group" aria-label={title}>
      <h3 className="command-section-title">{title}</h3>
      {children}
    </section>
  );
}

function CommandRow({
  icon: Icon,
  title,
  description,
  shortcut,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button variant="ghost" className="command-result" disabled={disabled} onClick={onClick}>
      <Icon size={16} aria-hidden="true" />
      <span className="command-result-copy">
        {title}
        {description && <small>{description}</small>}
      </span>
      {shortcut && (
        <Kbd className="command-result-shortcut">
          <Kbd.Content>{shortcut}</Kbd.Content>
        </Kbd>
      )}
    </Button>
  );
}

export function CommandPalette() {
  const navigation = useNavigation();
  const store = useAppStore();
  const client = useQueryClient();
  const navigate = useNavigate();
  const preferences = useDesktopPreferences();
  const removeHome = preferences.data?.removeHome === true;
  const root = useRef<HTMLDivElement>(null);
  const [savedSearch, setSearch] = useState('');
  const [practiceSearch, setPracticeSearch] = useState('');
  const [lesson, setLesson] = useState(0);
  const search = store.tour ? practiceSearch : savedSearch;
  useEffect(() => {
    if (!store.commandOpen) {
      setPracticeSearch('');
      setLesson(0);
    }
  }, [store.commandOpen]);
  const [debounced, setDebounced] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const query = search.trim();
  useEffect(() => {
    const id = setTimeout(() => setDebounced(query), 180);
    return () => clearTimeout(id);
  }, [query]);
  const registry = useQuery({
    queryKey: ['plugin-contributions'],
    queryFn: () => call<PluginContributions>('plugin_contributions'),
    enabled: store.commandOpen,
    retry: false,
  });
  const results = useQuery({
    queryKey: ['search', debounced],
    queryFn: () => call<SearchResponse>('search_all', { query: debounced }),
    enabled: store.commandOpen && !!query && query === debounced,
    retry: false,
  });
  const providers = useQuery({
    queryKey: ['plugins'],
    queryFn: () => call<PluginInfo[]>('plugin_list'),
    enabled: store.commandOpen,
    retry: false,
  });
  const sources =
    providers.data
      ?.filter(
        (p) =>
          p.enabled &&
          p.procedures?.includes('recent') &&
          p.grantedPermissions?.includes('storage.own'),
      )
      .map((p) => p.id) ?? [];
  const recent = useQuery({
    queryKey: ['recent-command', sources],
    enabled: store.commandOpen && !query && sources.length > 0,
    queryFn: async () => {
      const groups = await Promise.all(
        sources.map(async (id) => {
          const rows = await call<SearchResult[]>('plugin_procedure', {
            id,
            name: 'recent',
            payload: {},
            readOnly: true,
          }).catch(() => []);
          if (!Array.isArray(rows)) return [];
          return rows
            .slice(0, 8)
            .filter((row) => typeof row?.id === 'string' && typeof row.title === 'string')
            .map((row) => ({ ...row, pluginId: id }));
        }),
      );
      return groups.flat().slice(0, 8);
    },
  });
  const searchData = query && query === debounced ? results.data : undefined;
  const searching = !!query && (query !== debounced || results.isFetching);
  const searchError = query === debounced ? results.error?.message : undefined;
  const resultGroups = new Map<string, SearchResult[]>();
  for (const result of searchData?.results ?? []) {
    const title =
      navigation.find((item) => item.plugin === result.pluginId)?.title || result.pluginId;
    const group = resultGroups.get(title) || [];
    group.push(result);
    resultGroups.set(title, group);
  }
  const matches = (item: PluginContribution) =>
    `${item.name} ${item.description ?? ''} ${item.pluginId}`
      .toLocaleLowerCase()
      .includes(query.toLocaleLowerCase());
  const commands = (registry.data?.commands ?? []).filter(matches);
  const pages = [...(registry.data?.pages ?? []), ...(registry.data?.settings ?? [])].filter(
    (item) =>
      matches(item) && !navigation.some((p) => p.plugin === item.pluginId && p.pageId === item.id),
  );
  const settingsIds = new Set(
    (registry.data?.settings ?? []).map((item) => `${item.pluginId}:${item.id}`),
  );
  const destinations = [
    ...navigation.slice(0, -1).filter((item) => !(removeHome && item.path === '/')),
    { path: pluginManagementPath, title: '插件管理', icon: LayoutGrid },
    ...navigation.slice(-1),
  ].filter((item) => item.title.includes(query));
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
      go(
        navigation.find((p) => p.plugin === result.pluginId && p.pageId === result.pageId)?.path ??
          pluginPagePath(result.pluginId, result.pageId),
        {
          pluginPayload: result.payload ?? { resourceId: result.id },
        },
      );
      return;
    }
    const target = navigation.find((item) => item.plugin === result.pluginId);
    if (target) go(`${target.path}?id=${encodeURIComponent(result.id)}`);
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (store.tour || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(event.key)) return;
    const items = [
      ...(root.current?.querySelectorAll<HTMLButtonElement>(
        'button.command-result:not(:disabled)',
      ) ?? []),
    ];
    if (!items.length) return;
    const current = items.indexOf(event.target as HTMLButtonElement);
    const inSearch = event.target instanceof HTMLInputElement;
    if (event.key === 'Enter') {
      if (inSearch) {
        event.preventDefault();
        items[0].click();
      }
      return;
    }
    if (inSearch ? event.key === 'Home' || event.key === 'End' : current < 0) return;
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
    <Modal.Backdrop
      isOpen={store.commandOpen}
      onOpenChange={store.setCommand}
      className="islune-dialog-backdrop"
      isDismissable
    >
      <Modal.Container placement="center" scroll="inside" className="islune-dialog-container">
        <Modal.Dialog className="dialog-content command-palette">
          <div className="command-content" ref={root} onKeyDown={keyboard}>
            <Modal.Header className="command-header">
              <div className="dialog-heading">
                <Modal.Heading>搜索与命令</Modal.Heading>
                <Button
                  variant="ghost"
                  className="dialog-close"
                  aria-label="关闭"
                  onClick={() => store.setCommand(false)}
                >
                  <X size={16} />
                </Button>
              </div>
              <SearchField
                aria-label="搜索内容与命令"
                autoFocus
                value={search}
                onChange={
                  store.tour
                    ? (value) => {
                        setPracticeSearch(value);
                        setLesson(value.trim() ? 1 : 0);
                      }
                    : setSearch
                }
              >
                <SearchField.Group>
                  <SearchField.SearchIcon />
                  <SearchField.Input
                    maxLength={170}
                    placeholder="输入命令或搜索内容…"
                    onKeyDownCapture={(event) => {
                      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      event.stopPropagation();
                      store.setCommand(false);
                    }}
                  />
                  <SearchField.ClearButton aria-label="清空搜索" />
                </SearchField.Group>
              </SearchField>
            </Modal.Header>
            <Modal.Body className="command-results" aria-busy={!!busy} inert={!!store.tour}>
              {!query && (
                <CommandGroup title="快捷操作">
                  <CommandRow
                    icon={Plus}
                    title="快速新建"
                    onClick={() => {
                      store.setCommand(false);
                      store.setCapture(true);
                    }}
                  />
                </CommandGroup>
              )}
              {!query && !!recent.data?.length && (
                <CommandGroup title="最近访问">
                  {recent.data.map((result) => (
                    <CommandRow
                      key={result.pluginId + ':' + result.id}
                      icon={FileText}
                      title={result.title}
                      onClick={() => openResult(result)}
                    />
                  ))}
                </CommandGroup>
              )}
              {!!destinations.length && (
                <CommandGroup title="导航">
                  {destinations.map((item) => (
                    <CommandRow
                      key={item.path}
                      icon={item.icon}
                      title={item.title}
                      onClick={() => go(item.path)}
                    />
                  ))}
                </CommandGroup>
              )}
              {!!commands.length && (
                <CommandGroup title="插件命令">
                  {commands.map((command) => (
                    <CommandRow
                      key={`${command.pluginId}:${command.id}`}
                      icon={resolveIcon(command.icon) ?? Command}
                      title={command.name}
                      description={
                        busy === `${command.pluginId}:${command.id}`
                          ? '正在执行…'
                          : command.description || command.pluginId
                      }
                      shortcut={command.shortcut}
                      disabled={!!busy || !command.entrypoint}
                      onClick={() => void execute(command)}
                    />
                  ))}
                </CommandGroup>
              )}
              {!!pages.length && (
                <CommandGroup title="插件页面与设置">
                  {pages.map((page) => {
                    const setting = settingsIds.has(`${page.pluginId}:${page.id}`);
                    return (
                      <CommandRow
                        key={`${page.pluginId}:${page.id}`}
                        icon={resolveIcon(page.icon) ?? (setting ? Settings2 : LayoutGrid)}
                        title={page.name}
                        description={`${setting ? '插件设置' : '插件页面'} · ${page.pluginId}`}
                        onClick={() =>
                          setting
                            ? go(pluginManagementPath, { pluginSettingsId: page.pluginId })
                            : go(pluginPagePath(page.pluginId, page.id))
                        }
                      />
                    );
                  })}
                </CommandGroup>
              )}
              {[...resultGroups].map(([title, group]) => (
                <CommandGroup key={title} title={title}>
                  {group.map((result) => (
                    <CommandRow
                      key={`${result.pluginId}:${result.providerId ?? result.resourceType}:${result.id}`}
                      icon={FileText}
                      title={result.title || '未命名'}
                      description={result.excerpt ?? undefined}
                      onClick={() => openResult(result)}
                    />
                  ))}
                </CommandGroup>
              ))}
              {searching && (
                <p className="command-status" role="status">
                  正在搜索…
                </p>
              )}
              {(searchError || error) && (
                <p className="command-status" role="alert">
                  {error || searchError}
                </p>
              )}
              {registry.error && (
                <p className="command-status" role="status">
                  插件贡献暂时不可用：{registry.error.message}
                </p>
              )}
              {!!searchData?.failures.length && (
                <div className="command-status">
                  <p role="status">部分插件搜索未完成，其他结果仍可使用。</p>
                  <details>
                    <summary>查看详情</summary>
                    {searchData.failures.map((item) => (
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
              {searchData &&
                !searching &&
                !searchError &&
                !searchData.results.length &&
                !searchData.failures.length &&
                !commands.length &&
                !pages.length &&
                !destinations.length && (
                  <p className="command-status" role="status">
                    没有找到相关内容
                  </p>
                )}
            </Modal.Body>
            {store.tour ? (
              <PanelTour
                index={lesson}
                onChange={setLesson}
                steps={[
                  {
                    target: '.command-header .search-field',
                    title: '试着搜索',
                    text: '输入「设置」，看看下方有哪些匹配项。你也可以搜索插件页面、记录和命令。',
                    action: search.trim() ? undefined : '输入关键词',
                    input: true,
                  },
                  {
                    target: '.command-results',
                    title: '查看搜索结果',
                    text: '平时可以按 ↑ ↓ 选择，再按 Enter 打开。练习时只预览结果，点击右上角的叉号或按 Esc 继续。',
                    action: '点击关闭',
                  },
                ]}
              />
            ) : (
              <Modal.Footer className="command-footer">
                <span>
                  <Kbd>
                    <Kbd.Abbr keyValue="up" />
                  </Kbd>
                  <Kbd>
                    <Kbd.Abbr keyValue="down" />
                  </Kbd>
                  导航
                </span>
                <span>
                  <Kbd>
                    <Kbd.Content>Enter</Kbd.Content>
                  </Kbd>
                  确认
                </span>
                <span>
                  <Kbd>
                    <Kbd.Content>Esc</Kbd.Content>
                  </Kbd>
                  关闭
                </span>
              </Modal.Footer>
            )}
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

export function QuickCapture() {
  const store = useAppStore();
  const client = useQueryClient();
  const targets = useQuery({
    queryKey: ['capture-targets'],
    queryFn: () => call<{ id: string; name: string }[]>('capture_targets'),
    enabled: store.captureOpen,
  });
  const [selected, setTarget] = useState('');
  const target =
    targets.data?.find((item) => item.id === selected)?.id ?? targets.data?.[0]?.id ?? '';
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!target || busy || !content.trim()) return;
    setBusy(true);
    try {
      await call('capture_create', { target, content });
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
      <Textarea
        autoFocus
        placeholder="此刻，你在想什么？"
        value={content}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void save();
        }}
      />
      <DialogFooter>
        <Select
          style={{ width: 150, marginRight: 'auto' }}
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        >
          {!target && (
            <option value="">{targets.isPending ? '正在加载…' : '没有可用的收集插件'}</option>
          )}
          {targets.data?.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </Select>
        <Button variant="primary" busy={busy} disabled={!target || !content.trim()} onClick={save}>
          保存
          <Command size={12} />
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
