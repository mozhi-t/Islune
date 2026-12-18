import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call } from '../../services/core';
import { photos, photoSession } from './photos';
import type { Widget } from './layout';

vi.mock('../../services/core', () => ({ call: vi.fn() }));
const invoke = vi.mocked(call);
const tile = (settings: Widget['settings']): Widget => ({
  pluginId: 'system',
  widgetId: 'photo',
  instanceId: 'original',
  x: 0,
  y: 0,
  w: 2,
  h: 2,
  settings,
});

describe('dashboard photo saves', () => {
  beforeEach(() => {
    invoke.mockReset();
  });
  it('keeps old references and limits the collage to six local images', () => {
    expect(photos({ id: 'legacy' })).toEqual([{ id: 'legacy' }]);
    expect(
      photos({ images: [null, { src: 'https://invalid.test' }, ...Array(7).fill({ id: 'ok' })] }),
    ).toHaveLength(6);
  });
  it('shares imports across copies and retries without sending data URLs in a layout', async () => {
    const session = photoSession();
    const original = tile({
      mode: 'swipe',
      fit: 'contain',
      images: [{ src: 'data:image/webp;base64,AA==' }],
    });
    const copy = { ...original, instanceId: 'copy', page: 1 };
    const draft = { board: [original, copy] };
    invoke.mockResolvedValueOnce({ id: 'new' }).mockRejectedValueOnce(new Error('busy'));
    await expect(session.save(draft, [])).rejects.toThrow('busy');
    const committed = await session.save(draft, []);
    expect(invoke.mock.calls.filter(([name]) => name === 'dashboard_image')).toHaveLength(1);
    expect(JSON.stringify(committed.layouts)).not.toContain('base64');
    expect(committed.layouts.board.map((w) => w.settings)).toEqual(
      Array(2).fill({ mode: 'swipe', fit: 'contain', images: [{ id: 'new' }] }),
    );
    const keep = await session.save({ board: [copy] }, committed.layouts.board);
    expect(keep.removed.size).toBe(0);
    const clear = await session.save({ board: [] }, keep.layouts.board);
    expect([...clear.removed]).toEqual(['new']);
  });
  it('reclaims partial imports after a failed draft is discarded', async () => {
    const session = photoSession();
    const original = tile({
      images: [{ src: 'data:image/webp;base64,AA==' }, { src: 'data:image/webp;base64,AQ==' }],
    });
    invoke.mockResolvedValueOnce({ id: 'unused' }).mockRejectedValueOnce(new Error('busy'));
    await expect(session.save({ board: [original] }, [])).rejects.toThrow('busy');
    await session.save({ board: [] }, []);
    expect(invoke).toHaveBeenLastCalledWith('dashboard_save', {
      layouts: { board: [] },
      discardedImages: ['unused'],
    });
  });
});
