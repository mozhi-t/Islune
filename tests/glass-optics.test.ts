import { describe, expect, it } from 'vitest';
import { lensMap, lensOffset, type LensGeometry } from '../packages/ui/src/glass-optics';

const lens: LensGeometry = { width: 240, height: 64, radius: 30, depth: 16, amount: 12 };

describe('the rounded liquid lens', () => {
  it('preserves the flat center and samples nothing beyond the surface', () => {
    for (const [x, y] of [
      [120, 32],
      [16, 32],
      [224, 32],
      [-1, 32],
      [241, 32],
      [0, 0],
    ]) {
      expect(lensOffset(x!, y!, lens)).toEqual({ x: 0, y: 0 });
    }
    expect(lensOffset(1, 32, { ...lens, depth: 0 })).toEqual({ x: 0, y: 0 });
  });

  it('bends every edge inward with symmetric strength that fades toward the center', () => {
    const left = lensOffset(1, 32, lens);
    const right = lensOffset(239, 32, lens);
    const top = lensOffset(120, 1, lens);
    const bottom = lensOffset(120, 63, lens);
    expect(left.x).toBeGreaterThan(0);
    expect(left.y).toBeCloseTo(0, 12);
    expect(right.x).toBeCloseTo(-left.x, 12);
    expect(right.y).toBeCloseTo(0, 12);
    expect(top.y).toBeGreaterThan(0);
    expect(top.x).toBeCloseTo(0, 12);
    expect(bottom.y).toBeCloseTo(-top.y, 12);
    expect(bottom.x).toBeCloseTo(0, 12);
    const edgeStrength = [1, 4, 8, 12, 16].map((x) => lensOffset(x, 32, lens).x);
    expect(edgeStrength).toEqual([...edgeStrength].sort((a, b) => b - a));
    expect(edgeStrength.at(-1)).toBe(0);
  });

  it('keeps the rounded corner finite, smooth and mirrored in both axes', () => {
    const corner = lensOffset(10.5, 10.5, lens);
    const nearby = lensOffset(10.51, 10.5, lens);
    const mirrored = lensOffset(229.5, 53.5, lens);
    expect(corner.x).toBeGreaterThan(0);
    expect(corner.y).toBeGreaterThan(0);
    expect(corner.x).toBeCloseTo(corner.y, 12);
    expect(Math.hypot(nearby.x - corner.x, nearby.y - corner.y)).toBeLessThan(0.1);
    expect(mirrored.x).toBeCloseTo(-corner.x, 12);
    expect(mirrored.y).toBeCloseTo(-corner.y, 12);
    for (let y = -1; y <= 65; y += 2) {
      for (let x = -1; x <= 241; x += 2) {
        const offset = lensOffset(x, y, lens);
        expect(Number.isFinite(offset.x) && Number.isFinite(offset.y)).toBe(true);
        expect(Math.hypot(offset.x, offset.y)).toBeLessThanOrEqual(lens.amount + 1e-10);
      }
    }
  });

  it('bounds allocation for large sheets while retaining a neutral opaque center', () => {
    const map = lensMap({ width: 4096, height: 2048, radius: 96, depth: 25, amount: 20 });
    expect(map.width).toBe(512);
    expect(map.height).toBe(256);
    expect(map.pixels.byteLength).toBe(512 * 256 * 4);
    const center = (Math.floor(map.height / 2) * map.width + Math.floor(map.width / 2)) * 4;
    expect([...map.pixels.slice(center, center + 4)]).toEqual([128, 128, 128, 255]);
    expect(
      map.pixels.every((value, index) =>
        index % 4 === 2 ? value === 128 : index % 4 === 3 ? value === 255 : true,
      ),
    ).toBe(true);
  });
});
