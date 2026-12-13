import { settings } from './core';

export interface RecentNote {
  id: string;
  time: string;
}
interface RecentStorage {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<unknown>;
}
const key = 'ui.recentNotes';
const maxEntries = 100;

function normalize(value: unknown): RecentNote[] {
  if (!Array.isArray(value)) return [];
  const valid = value.filter(
    (entry): entry is RecentNote =>
      !!entry &&
      typeof entry === 'object' &&
      typeof entry.id === 'string' &&
      entry.id.length > 0 &&
      entry.id.length <= 256 &&
      typeof entry.time === 'string' &&
      Number.isFinite(Date.parse(entry.time)),
  );
  valid.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const seen = new Set<string>();
  return valid
    .filter((entry) => {
      if (seen.has(entry.id)) return false;
      seen.add(entry.id);
      return true;
    })
    .slice(0, maxEntries)
    .map((entry) => ({ id: entry.id, time: entry.time }));
}

export function createRecentNotesStore(
  storage: RecentStorage,
  now = () => new Date().toISOString(),
) {
  let queue: Promise<unknown> = Promise.resolve();
  let entries: RecentNote[] | undefined;
  const copy = () => (entries ?? []).map((entry) => ({ ...entry }));
  async function ensureLoaded() {
    if (!entries) entries = normalize(await storage.get<unknown>(key));
  }
  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const pending = queue.catch(() => {}).then(operation);
    queue = pending;
    return pending;
  }
  return {
    load: () =>
      enqueue(async () => {
        await ensureLoaded();
        return copy();
      }),
    visit: (id: string) => {
      // Capture actual selection time before waiting on an earlier disk write.
      const time = now();
      return enqueue(async () => {
        if (!id || id.length > 256 || !Number.isFinite(Date.parse(time)))
          throw new Error('笔记访问信息无效');
        await ensureLoaded();
        const next = normalize([{ id, time }, ...entries!.filter((entry) => entry.id !== id)]);
        await storage.set(key, next);
        entries = next;
        return copy();
      });
    },
  };
}

const recentNotes = createRecentNotesStore(settings);
export const loadRecentNotes = recentNotes.load;
export const recordRecentNote = recentNotes.visit;
