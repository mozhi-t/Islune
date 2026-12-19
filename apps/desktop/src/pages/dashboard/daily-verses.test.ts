import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dailyVerses, verseDay } from './daily-verses';

describe('daily verses', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 4, 7, 12));
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key),
      setItem: (key: string, value: string) => data.set(key, value),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it('requests three spaced samples without credentials and reuses them until local midnight', async () => {
    const timings: number[] = [];
    const request = vi.fn(async () => {
      timings.push(Date.now());
      return Response.json({ hitokoto: '今日金句' + timings.length, from_who: '示例作者' });
    });
    vi.stubGlobal('fetch', request);
    const day = verseDay(new Date());
    const task = dailyVerses(day);
    await vi.advanceTimersByTimeAsync(2400);
    const lines = await task;
    expect(lines.map(([t]) => t).sort()).toEqual(['今日金句1', '今日金句2', '今日金句3']);
    expect(timings[1] - timings[0]).toBeGreaterThanOrEqual(1000);
    expect(timings[2] - timings[1]).toBeGreaterThanOrEqual(1000);
    expect(request).toHaveBeenCalledWith(
      'https://v1.hitokoto.cn/?min_length=6&max_length=20',
      expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer' }),
    );
    expect(await dailyVerses(day)).toEqual(lines);
    expect(request).toHaveBeenCalledTimes(3);
    vi.setSystemTime(new Date(2026, 4, 8, 0));
    const next = dailyVerses(verseDay(new Date()));
    await vi.advanceTimersByTimeAsync(2400);
    expect(await next).not.toEqual(lines);
    expect(request).toHaveBeenCalledTimes(6);
  });
  it('fills duplicate or missing slots and tolerates unavailable storage and network', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ hitokoto: '同一句诗', from: '诗集' })),
    );
    const result = dailyVerses(verseDay(new Date()));
    await vi.advanceTimersByTimeAsync(2500);
    const texts = (await result).map((line) => line[0]);
    expect(texts).toHaveLength(3);
    expect(new Set(texts).size).toBe(3);
    expect(texts).toContain('同一句诗');
    vi.stubGlobal('localStorage', undefined);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const local = await dailyVerses(verseDay(new Date()));
    expect(local).toHaveLength(3);
    expect(local.flat()).not.toContain('同一句诗');
  });
});
