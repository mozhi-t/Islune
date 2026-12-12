import { describe, expect, it } from 'vitest';
import { bookmarkPath, createBookmarksStore, normalizeBookmarks, type Bookmark } from './bookmarks';

describe('safe local bookmarks', () => {
  it('preserves specific resources and settings while rejecting external and escaped routes', () => {
    expect(bookmarkPath('/notes?id=%E6%98%9F%E5%BA%8F')).toBe('/notes?id=%E6%98%9F%E5%BA%8F');
    expect(bookmarkPath('/settings?section=sync')).toBe('/settings?section=sync');
    expect(bookmarkPath('/settings?section=privacy')).toBe('/settings?section=privacy');
    expect(bookmarkPath('/plugin/com.example.focus/focus-history?id=session-1')).toBe(
      '/plugin/com.example.focus/focus-history?id=session-1',
    );
    for (const path of [
      'https://evil.example/notes',
      '//evil.example/notes',
      'javascript:alert(1)',
      '/notes/../settings',
      '/%6eotes',
      '/notes\\..\\settings',
      '/notes#bad',
      '/notes?id=1&id=2',
      '/settings?section=unknown',
      '/notes?redirect=https://evil.example',
      '/unknown',
      '/plugin/../notes',
      '/notes?id=%0A',
    ]) {
      expect(bookmarkPath(path), path).toBeNull();
    }
  });

  it('serializes add, rename and removal and reads the same persisted entries after reopening', async () => {
    let stored: unknown = null;
    const writes: string[] = [];
    const storage = {
      get: async <T>() => structuredClone(stored) as T | null,
      set: async (key: string, value: unknown) => {
        writes.push(key);
        stored = structuredClone(value);
      },
    };
    const store = createBookmarksStore(storage);
    await Promise.all([
      store.save('/notes?id=one', ' 第一份笔记 '),
      store.save('/task-list', '日历'),
    ]);
    await store.save('/notes?id=one', '重命名');
    expect(await createBookmarksStore(storage).load()).toEqual([
      { path: '/notes?id=one', title: '重命名' },
      { path: '/task-list', title: '日历' },
    ]);
    await store.remove('/task-list');
    expect(await store.load()).toEqual([{ path: '/notes?id=one', title: '重命名' }]);
    expect(writes).toEqual(Array(4).fill('ui.bookmarks'));
  });

  it('cleans corrupt entries, deduplicates canonical URLs and enforces the hundred-entry limit', async () => {
    const entries = Array.from({ length: 100 }, (_, i) => ({
      path: `/notes?id=n${i}`,
      title: `笔记${i}`,
    }));
    let stored: unknown = entries;
    expect(
      normalizeBookmarks([
        null,
        { path: 'javascript:bad', title: 'bad' },
        { path: '/notes?id=a%20b', title: '第一项' },
        { path: '/notes?id=a+b', title: '重复' },
        { path: '/fragments', title: '\n' },
      ]),
    ).toEqual([{ path: '/notes?id=a+b', title: '第一项' }]);
    const store = createBookmarksStore({
      get: async <T>() => stored as T,
      set: async (_key, value) => {
        stored = value;
      },
    });
    await expect(store.save('/notes?id=more', '超额')).rejects.toThrow('最多保存 100');
    expect(await store.save('/notes?id=n1', '仍可改名')).toHaveLength(100);
    expect((stored as Bookmark[])[1].title).toBe('仍可改名');
  });

  it('does not report failed writes as saved and accepts later retries', async () => {
    let stored: unknown = [];
    let fail = true;
    const store = createBookmarksStore({
      get: async <T>() => stored as T,
      set: async (_key, value) => {
        if (fail) {
          fail = false;
          throw new Error('disk full');
        }
        stored = value;
      },
    });
    await expect(store.save('/notes', '笔记')).rejects.toThrow('disk full');
    expect(await store.load()).toEqual([]);
    await expect(store.save('/notes', '重试')).resolves.toEqual([
      { path: '/notes', title: '重试' },
    ]);
    await expect(store.save('/notes', 'x'.repeat(121))).rejects.toThrow('1 至 120');
    await expect(store.save('file:///data/workspace.db', '数据库')).rejects.toThrow('有效页面');
  });
});
