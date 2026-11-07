const pending = new Map<string, () => Promise<void>>();
export function registerSave(id: string, save: () => Promise<void>) {
  pending.set(id, save);
  return () => {
    if (pending.get(id) === save) pending.delete(id);
  };
}
export async function flushSave(id: string) {
  await pending.get(id)?.();
}
export async function flushAll() {
  await Promise.all([...pending.values()].map((save) => save()));
}
