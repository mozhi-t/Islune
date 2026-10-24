import { describe, expect, it } from 'vitest';
import {
  lensMap,
  lensOffset,
  lensTileMap,
  lensTiles,
  sheetTextureGeometry,
  type LensGeometry,
} from '../packages/ui/src/glass-optics';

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

  it('keeps the optimized map identical to point sampling for sheets and spectral controls', () => {
    for (const geometry of [
      lens,
      { width: 55, height: 55, radius: 27.5, depth: 12, amount: 24 },
      { width: 856, height: 616, radius: 40, depth: 18, amount: 24 },
      { width: 360, height: 240, radius: 8, depth: 18, amount: 24 },
      { width: 40, height: 24, radius: 12, depth: 5, amount: 10, sampling: 3, dispersion: -1 },
      { width: 40, height: 24, radius: 12, depth: 10, amount: 14, sampling: 3, dispersion: 1 },
    ] satisfies LensGeometry[]) {
      const map = lensMap(geometry);
      const expected = new Uint8ClampedArray(map.pixels.length);
      for (let y = 0; y < map.height; y++) {
        for (let x = 0; x < map.width; x++) {
          const offset = lensOffset(
            ((x + 0.5) * geometry.width) / map.width,
            ((y + 0.5) * geometry.height) / map.height,
            geometry,
          );
          const spectral = geometry.dispersion;
          const intensity =
            ((x + 0.5 - map.width / 2) * (y + 0.5 - map.height / 2)) /
            ((map.width * map.height) / 4);
          const factor = spectral === undefined ? 1 : 1 + intensity * spectral;
          const normalization = geometry.amount * (spectral === undefined ? 1 : 2);
          const at = (y * map.width + x) * 4;
          expected[at] = 128 + ((offset.x * factor) / normalization) * 127;
          expected[at + 1] = 128 + ((offset.y * factor) / normalization) * 127;
          expected[at + 2] = 128;
          expected[at + 3] = 255;
        }
      }
      expect(map.pixels).toEqual(expected);
    }
  });

  it('shares nearby sheet textures while keeping corner radii valid during expansion', () => {
    const geometry = { width: 559.1, height: 319.1, radius: 39.4, depth: 18, amount: 24 };
    const sample = sheetTextureGeometry(geometry);
    expect(sample).toEqual(sheetTextureGeometry({ ...geometry, width: 560.9, height: 320.9 }));
    expect(Math.abs(sample.width - geometry.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(sample.height - geometry.height)).toBeLessThanOrEqual(2);
    expect(sample.depth).toBe(18);
    expect(sample.amount).toBe(24);
    const drop = sheetTextureGeometry({ ...geometry, width: 51, height: 51, radius: 25.5 });
    expect(drop.radius).toBeLessThanOrEqual(Math.min(drop.width, drop.height) / 2);
  });

  it('tiles only the edge without output overlap and keeps a large clear center', () => {
    const geometry = { width: 560, height: 320, radius: 40, depth: 18, amount: 24 };
    const tiles = lensTiles(geometry);
    const active = tiles.filter((tile) => tile.width > 0 && tile.height > 0);
    expect(active).toHaveLength(4);
    for (let i = 0; i < active.length; i++) {
      for (const other of active.slice(i + 1)) {
        const tile = active[i]!;
        const overlapWidth =
          Math.min(tile.x + tile.width, other.x + other.width) - Math.max(tile.x, other.x);
        const overlapHeight =
          Math.min(tile.y + tile.height, other.y + other.height) - Math.max(tile.y, other.y);
        expect(overlapWidth <= 0 || overlapHeight <= 0).toBe(true);
      }
    }
    expect(active.reduce((area, tile) => area + tile.width * tile.height, 0)).toBeLessThan(
      560 * 320 * 0.25,
    );
    const drop = lensTiles({ ...geometry, width: 64, height: 64, radius: 32 });
    expect(drop.filter((tile) => tile.width > 0 && tile.height > 0)).toHaveLength(2);
  });

  it('covers every refracting point once and keeps all RGB samples inside its tile input', () => {
    const violations: string[] = [];
    for (const geometry of [
      { width: 64, height: 64, radius: 32, depth: 18, amount: 24 },
      { width: 136, height: 90, radius: 40, depth: 18, amount: 24 },
      { width: 560, height: 320, radius: 40, depth: 18, amount: 24 },
      { width: 320, height: 560, radius: 40, depth: 18, amount: 24 },
    ]) {
      const tiles = lensTiles(geometry);
      for (let y = 0.5; y < geometry.height; y += 3) {
        for (let x = 0.5; x < geometry.width; x += 3) {
          const offset = lensOffset(x, y, geometry);
          if (!offset.x && !offset.y) continue;
          const outputs = tiles.filter(
            (tile) =>
              x >= tile.x && x < tile.x + tile.width && y >= tile.y && y < tile.y + tile.height,
          );
          if (outputs.length !== 1) {
            violations.push(`output ${geometry.width}:${x},${y}`);
            continue;
          }
          const tile = outputs[0]!;
          for (const wavelength of [0.9, 1, 1.1]) {
            const sourceX = x + offset.x * wavelength;
            const sourceY = y + offset.y * wavelength;
            if (
              sourceX < tile.sourceX ||
              sourceX > tile.sourceX + tile.sourceWidth ||
              sourceY < tile.sourceY ||
              sourceY > tile.sourceY + tile.sourceHeight
            )
              violations.push(`input ${geometry.width}:${tile.name}:${x},${y}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('crops every tile on the same global texel grid without changing displacement pixels', () => {
    const geometry = { width: 560, height: 320, radius: 40, depth: 18, amount: 24 };
    const map = lensMap(geometry);
    const stepX = geometry.width / map.width;
    const stepY = geometry.height / map.height;
    const mismatches: string[] = [];
    for (const tile of lensTiles(geometry)) {
      const crop = lensTileMap(geometry, map, tile);
      const originX = Math.round(crop.x / stepX);
      const originY = Math.round(crop.y / stepY);
      expect(crop.x / stepX).toBeCloseTo(originX, 10);
      expect(crop.y / stepY).toBeCloseTo(originY, 10);
      expect(crop.cssWidth / crop.width).toBeCloseTo(stepX, 10);
      expect(crop.cssHeight / crop.height).toBeCloseTo(stepY, 10);
      for (let y = 0; y < crop.height; y++) {
        for (let x = 0; x < crop.width; x++) {
          const globalX = originX + x;
          const globalY = originY + y;
          const inside =
            globalX >= 0 && globalX < map.width && globalY >= 0 && globalY < map.height;
          for (let channel = 0; channel < 4; channel++) {
            const actual = crop.pixels[(y * crop.width + x) * 4 + channel];
            const expected = inside
              ? map.pixels[(globalY * map.width + globalX) * 4 + channel]
              : channel === 3
                ? 255
                : 128;
            if (actual !== expected) mismatches.push(`${tile.name}:${x},${y}:${channel}`);
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
  });
});
