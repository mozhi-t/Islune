import { call } from '../../services/core';
import { system, type Layouts, type Widget } from './layout';

export const maxPhotos = 6;
export type PhotoRef = { id: string } | { src: string };

function isPhoto(value: unknown): value is PhotoRef {
  if (!value || typeof value !== 'object') return false;
  return (
    ('id' in value && typeof value.id === 'string') ||
    ('src' in value &&
      typeof value.src === 'string' &&
      /^data:image\/(webp|jpeg|png);base64,/.test(value.src))
  );
}

export function photos(settings?: Widget['settings']): PhotoRef[] {
  const items: unknown[] = Array.isArray(settings?.images) ? settings.images : [settings];
  return items.filter(isPhoto).slice(0, maxPhotos);
}

export function photoOptions(settings?: Widget['settings']) {
  const mode = settings?.mode === 'swipe' ? 'swipe' : 'grid';
  const fit = settings?.fit;
  return { mode, fit: fit === 'contain' || fit === 'fill' ? fit : 'cover' } as const;
}

export async function readPhoto(file: File): Promise<PhotoRef> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { src: canvas.toDataURL('image/webp', 0.9) };
  } finally {
    bitmap.close();
  }
}

const isPicture = (item: Widget) => item.pluginId === system && item.widgetId === 'photo';

// Keep drafts local until save. Copies and retries share the same import.
export function photoSession() {
  const imported = new WeakMap<PhotoRef, string>();
  const staged = new Set<string>();
  const idOf = (photo: PhotoRef) => ('id' in photo ? photo.id : imported.get(photo));
  function ids(board: Widget[]) {
    return new Set(
      board
        .filter(isPicture)
        .flatMap((w) => photos(w.settings).map(idOf))
        .filter((id) => id !== undefined),
    );
  }
  async function save(snapshot: Layouts, previous: Widget[]) {
    const board: Widget[] = [];
    for (const item of snapshot.board) {
      if (!isPicture(item)) {
        board.push(item);
        continue;
      }
      const images = [];
      for (const photo of photos(item.settings)) {
        let id = idOf(photo);
        if (!id && 'src' in photo) {
          const result = await call<{ id: string }>('dashboard_image', {
            encoded: photo.src.split(',')[1],
          });
          id = result.id;
          imported.set(photo, id);
          staged.add(id);
        }
        if (id) images.push({ id });
      }
      board.push({ ...item, settings: { ...photoOptions(item.settings), images } });
    }
    const layouts = { ...snapshot, board };
    const live = ids(board);
    const discardedImages = [...staged].filter((id) => !live.has(id));
    await call('dashboard_save', { layouts, discardedImages });
    const removed = new Set([...ids(previous), ...discardedImages].filter((id) => !live.has(id)));
    staged.clear();
    return { layouts, removed };
  }
  return { save, ids };
}
