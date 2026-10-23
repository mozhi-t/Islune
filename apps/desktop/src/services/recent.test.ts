import { describe, expect, it } from 'vitest';
import { createRecentNotesStore, type RecentNote } from './recent';

describe('recent note visits', () => {
  it('serializes rapid visits and persists actual access order without changing documents', async () => {
    let stored: unknown = null;
    const writes: string[] = [];
    let release!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const store = createRecentNotesStore(
      {
        get: async <T>() => stored as T | null,
        set: async (key, value) => {
          writes.push(key);
          if (++calls === 1) await firstWrite;
          stored = value;
        },
      },
      () => `2026-10-24T12:00:0${calls}Z`,
    );
    const a = store.visit('note-a');
    const b = store.visit('note-b');
    await Promise.resolve();
    await Promise.resolve();
    release();
    await Promise.all([a, b]);
    expect((stored as RecentNote[]).map((row) => row.id)).toEqual(['note-b', 'note-a']);
    expect(writes).toEqual(['ui.recentNotes', 'ui.recentNotes']);
    expect((await store.load()).map((row) => row.id)).toEqual(['note-b', 'note-a']);
  });

  it('deduplicates repeat visits, keeps the newest hundred and survives reopening', async () => {
    let stored: unknown = Array.from({ length: 105 }, (_, index) => ({
      id: `n${index}`,
      time: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    }));
    const storage = {
      get: async <T>() => stored as T | null,
      set: async (_key: string, value: unknown) => {
        stored = value;
      },
    };
    const store = createRecentNotesStore(storage, () => '2026-10-24T12:00:00Z');
    await store.visit('n10');
    await store.visit('n10');
    const restored = await createRecentNotesStore(storage).load();
    expect(restored).toHaveLength(100);
    expect(restored[0]).toEqual({ id: 'n10', time: '2026-10-24T12:00:00Z' });
    expect(new Set(restored.map((row) => row.id)).size).toBe(100);
  });

  it('rejects malformed history and can continue after a failed write', async () => {
    let failed = false;
    const store = createRecentNotesStore(
      {
        get: async <T>() =>
          [{ id: 'bad', time: 'yesterday' }, null, { id: '', time: '2026-01-01' }] as T,
        set: async () => {
          if (!failed) {
            failed = true;
            throw new Error('disk error');
          }
        },
      },
      () => '2026-10-24T12:00:00Z',
    );
    await expect(store.visit('first')).rejects.toThrow('disk error');
    expect(await store.visit('second')).toEqual([{ id: 'second', time: '2026-10-24T12:00:00Z' }]);
  });
});
