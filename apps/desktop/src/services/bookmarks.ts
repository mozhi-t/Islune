import { settings } from './core';

export interface Bookmark {
  path: string;
  title: string;
}
interface BookmarkStorage {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<unknown>;
}
const key = 'ui.bookmarks';
export const bookmarkLimit = 100;
const pages = new Set([
  '/',
  '/notes',
  '/task-list',
  '/fragments',
  '/subscriptions',
  '/whiteboard',
  '/plugins',
  '/settings',
]);
const resourcePages = new Set([
  '/notes',
  '/task-list',
  '/fragments',
  '/subscriptions',
  '/whiteboard',
]);
const sections = new Set([
  'general',
  'appearance',
  'sidebar',
  'shortcuts',
  'notifications',
  'data',
  'sync',
  'plugins',
  'permissions',
  'privacy',
  'about',
]);
const pluginPath = /^\/plugin\/[a-z][a-z0-9]*(?:\.[a-z][a-z0-9-]*){2,}\/[a-z][a-z0-9._-]{0,95}$/;

/** Store only explicit app routes. Never turn arbitrary URL input into navigation. */
export function bookmarkPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || /[\\#\u0000-\u001f\u007f]/.test(value))
    return null;
  const [originalPathname, ...queryParts] = value.split('?');
  const pathname = originalPathname === '/ideas' ? '/fragments' : originalPathname;
  if (queryParts.length > 1 || (!pages.has(pathname) && !pluginPath.test(pathname))) return null;
  const query = new URLSearchParams(queryParts[0] ?? '');
  const canonical = new URLSearchParams();
  for (const [name, content] of query) {
    if (canonical.has(name)) return null;
    if (name === 'id' && (resourcePages.has(pathname) || pluginPath.test(pathname))) {
      if (!content || content.length > 256 || /[\u0000-\u001f\u007f]/.test(content)) return null;
      canonical.set(name, content);
    } else if (name === 'section' && pathname === '/settings' && sections.has(content)) {
      canonical.set(name, content);
    } else return null;
  }
  return canonical.size ? `${pathname}?${canonical.toString()}` : pathname;
}

function bookmarkTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const title = value.trim();
  return title && title.length <= 120 && !/[\u0000-\u001f\u007f]/.test(title) ? title : null;
}

export function normalizeBookmarks(value: unknown): Bookmark[] {
  if (!Array.isArray(value)) return [];
  const result: Bookmark[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const path = bookmarkPath(item.path);
    const title = bookmarkTitle(item.title);
    if (!path || !title || seen.has(path)) continue;
    seen.add(path);
    result.push({ path, title });
    if (result.length === bookmarkLimit) break;
  }
  return result;
}

export function createBookmarksStore(storage: BookmarkStorage) {
  let queue: Promise<unknown> = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>) {
    const pending = queue.catch(() => {}).then(operation);
    queue = pending;
    return pending;
  }
  const load = async () => normalizeBookmarks(await storage.get<unknown>(key));
  return {
    load: () => enqueue(load),
    save: (rawPath: string, rawTitle: string) =>
      enqueue(async () => {
        const path = bookmarkPath(rawPath);
        const title = bookmarkTitle(rawTitle);
        if (!path) throw new Error('只能收藏星序中的有效页面或资源');
        if (!title) throw new Error('收藏名称需要 1 至 120 个字符，且不能包含换行');
        const entries = await load();
        const existing = entries.findIndex((item) => item.path === path);
        if (existing >= 0) entries[existing] = { path, title };
        else {
          if (entries.length >= bookmarkLimit)
            throw new Error('最多保存 100 个收藏，请先移除不再需要的入口');
          entries.push({ path, title });
        }
        await storage.set(key, entries);
        return entries;
      }),
    remove: (rawPath: string) =>
      enqueue(async () => {
        const path = bookmarkPath(rawPath);
        if (!path) throw new Error('收藏地址无效');
        const entries = (await load()).filter((item) => item.path !== path);
        await storage.set(key, entries);
        return entries;
      }),
  };
}

export const bookmarks = createBookmarksStore(settings);
