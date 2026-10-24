/*
 * Lens profile adapted from AndroidLiquidGlass.
 * Copyright 2025 Kyant
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * The DOM renderer, cache and SVG channel composition are Islune's implementation.
 * Reference and modifications: docs/design-system/glass-sources.md.
 */

export interface LensGeometry {
  width: number;
  height: number;
  radius: number;
  depth: number;
  amount: number;
  /** Android's position-dependent spectral sample; undefined keeps the plain lens. */
  dispersion?: number;
  /** Supersample small curved rims before their interactive display scaling. */
  sampling?: number;
}

/** Signed distance and outward normal of a rounded rectangle in local CSS pixels. */
function roundedRect(x: number, y: number, width: number, height: number, radius: number) {
  const px = x - width / 2;
  const py = y - height / 2;
  const qx = Math.abs(px) - width / 2 + radius;
  const qy = Math.abs(py) - height / 2 + radius;
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  const length = Math.hypot(ax, ay);
  return {
    distance: length + Math.min(Math.max(qx, qy), 0) - radius,
    nx: (length > 0 ? ax / length : qx > qy ? 1 : 0) * Math.sign(px),
    ny: (length > 0 ? ay / length : qy >= qx ? 1 : 0) * Math.sign(py),
  };
}

export function lensOffset(x: number, y: number, geometry: LensGeometry) {
  const { width, height, radius, amount } = geometry;
  const shape = roundedRect(x, y, width, height, radius);
  const depth = Math.min(geometry.depth, Math.min(width, height) / 2);
  const inside = -shape.distance;
  if (inside < 0 || inside >= depth || depth <= 0) return { x: 0, y: 0 };
  // A larger normal radius makes the lens turn smoothly through the corner.
  const normal = roundedRect(x, y, width, height, Math.min(radius * 1.5, width / 2, height / 2));
  const t = 1 - inside / depth;
  const profile = 1 - Math.sqrt(Math.max(0, 1 - t * t));
  return { x: -normal.nx * amount * profile, y: -normal.ny * amount * profile };
}

/**
 * Nearby sheet sizes share a sampling texture while the SVG surface keeps its
 * exact bounds. The four-pixel grid avoids repeated PNG encoding as a spring
 * settles, while keeping each sampled surface dimension within two CSS pixels.
 */
export function sheetTextureGeometry(geometry: LensGeometry): LensGeometry {
  const width = Math.max(4, Math.round(geometry.width / 4) * 4);
  const height = Math.max(4, Math.round(geometry.height / 4) * 4);
  return {
    ...geometry,
    width,
    height,
    radius: Math.min(Math.round(geometry.radius / 2) * 2, width / 2, height / 2),
  };
}

export interface LensTile {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  sourceX: number;
  sourceY: number;
  sourceWidth: number;
  sourceHeight: number;
}

/** Non-overlapping optical outputs; only their input sampling areas have guards. */
export function lensTiles(geometry: LensGeometry): LensTile[] {
  const { width, height } = geometry;
  const band = Math.max(0, Math.min(geometry.depth, width / 2, height / 2));
  const corner = Math.min(Math.max(geometry.radius, band), width / 2, height / 2);
  const shift = Math.abs(geometry.amount) * 1.1;
  const reach = Math.max(band, shift);
  const halo = 2; // Three standard deviations of the shared 0.65px softening.
  const tile = (
    name: string,
    x: number,
    y: number,
    w: number,
    h: number,
    sourceX: number,
    sourceY: number,
    sourceWidth: number,
    sourceHeight: number,
  ): LensTile => ({
    name,
    x,
    y,
    width: w,
    height: h,
    sourceX: sourceX - halo,
    sourceY: sourceY - halo,
    sourceWidth: sourceWidth + halo * 2,
    sourceHeight: sourceHeight + halo * 2,
  });
  // Group each pair of corners along the shorter axis. Four filter pipelines
  // cost less than eight independent backdrop readbacks, while the broad flat
  // center stays entirely outside every output surface.
  return width >= height
    ? [
        tile('left-corners', 0, 0, corner, height, 0, 0, corner + shift, height),
        tile(
          'right-corners',
          width - corner,
          0,
          corner,
          height,
          width - corner - shift,
          0,
          corner + shift,
          height,
        ),
        tile('top', corner, 0, width - corner * 2, band, corner, 0, width - corner * 2, reach),
        tile(
          'bottom',
          corner,
          height - band,
          width - corner * 2,
          band,
          corner,
          height - reach,
          width - corner * 2,
          reach,
        ),
      ]
    : [
        tile('top-corners', 0, 0, width, corner, 0, 0, width, corner + shift),
        tile(
          'bottom-corners',
          0,
          height - corner,
          width,
          corner,
          0,
          height - corner - shift,
          width,
          corner + shift,
        ),
        tile('left', 0, corner, band, height - corner * 2, 0, corner, reach, height - corner * 2),
        tile(
          'right',
          width - band,
          corner,
          band,
          height - corner * 2,
          width - reach,
          corner,
          reach,
          height - corner * 2,
        ),
      ];
}

/** Crop on the original global texel grid; outside the shape stays neutral. */
export function lensTileMap(
  geometry: LensGeometry,
  map: ReturnType<typeof lensMap>,
  tile: LensTile,
) {
  const stepX = geometry.width / map.width;
  const stepY = geometry.height / map.height;
  const startX = Math.floor(tile.sourceX / stepX);
  const startY = Math.floor(tile.sourceY / stepY);
  const endX = Math.ceil((tile.sourceX + tile.sourceWidth) / stepX);
  const endY = Math.ceil((tile.sourceY + tile.sourceHeight) / stepY);
  const width = Math.max(1, endX - startX);
  const height = Math.max(1, endY - startY);
  const pixels = new Uint8ClampedArray(width * height * 4);
  const neutral = new Uint8ClampedArray([128, 128, 128, 255]);
  new Uint32Array(pixels.buffer).fill(new Uint32Array(neutral.buffer)[0]!);
  const fromX = Math.max(0, startX);
  const toX = Math.min(map.width, endX);
  if (toX > fromX) {
    for (let y = Math.max(0, startY); y < Math.min(map.height, endY); y++) {
      const source = (y * map.width + fromX) * 4;
      const target = ((y - startY) * width + fromX - startX) * 4;
      pixels.set(map.pixels.subarray(source, source + (toX - fromX) * 4), target);
    }
  }
  return {
    pixels,
    width,
    height,
    x: startX * stepX,
    y: startY * stepY,
    cssWidth: width * stepX,
    cssHeight: height * stepY,
  };
}

/** Bounded texture allocation; the flat center never evaluates the lens profile. */
export function lensMap(geometry: LensGeometry) {
  const ratio = Math.min(geometry.sampling ?? 1, 512 / geometry.width, 256 / geometry.height);
  const width = Math.max(1, Math.ceil(geometry.width * ratio));
  const height = Math.max(1, Math.ceil(geometry.height * ratio));
  const pixels = new Uint8ClampedArray(width * height * 4);
  const neutral = new Uint8ClampedArray([128, 128, 128, 255]);
  // Read the word from bytes so the fill also preserves RGBA on big-endian hosts.
  new Uint32Array(pixels.buffer).fill(new Uint32Array(neutral.buffer)[0]!);
  const edge = Math.max(
    geometry.radius,
    Math.min(geometry.depth, Math.min(geometry.width, geometry.height) / 2),
  );
  const edgeColumns = Math.ceil((edge * width) / geometry.width);
  const spectral = geometry.dispersion;
  const normalization = (geometry.amount || 1) * (spectral === undefined ? 1 : 2);
  if (spectral === undefined) {
    // The plain lens is symmetric in both axes. Sample one quadrant and reflect
    // its signed vector, rather than solving identical corner normals four
    // times. The control's position-dependent dispersion uses the full path.
    const halfWidth = Math.ceil(width / 2);
    const halfHeight = Math.ceil(height / 2);
    for (let y = 0; y < halfHeight; y++) {
      const localY = ((y + 0.5) * geometry.height) / height;
      const columns = localY >= edge ? Math.min(halfWidth, edgeColumns) : halfWidth;
      const mirrorY = height - 1 - y;
      for (let x = 0; x < columns; x++) {
        const offset = lensOffset(((x + 0.5) * geometry.width) / width, localY, geometry);
        const red = (offset.x / normalization) * 127;
        const green = (offset.y / normalization) * 127;
        const mirrorX = width - 1 - x;
        const topLeft = (y * width + x) * 4;
        const topRight = (y * width + mirrorX) * 4;
        const bottomLeft = (mirrorY * width + x) * 4;
        const bottomRight = (mirrorY * width + mirrorX) * 4;
        pixels[topLeft] = pixels[bottomLeft] = 128 + red;
        pixels[topRight] = pixels[bottomRight] = 128 - red;
        pixels[topLeft + 1] = pixels[topRight + 1] = 128 + green;
        pixels[bottomLeft + 1] = pixels[bottomRight + 1] = 128 - green;
      }
    }
    return { pixels, width, height };
  }
  for (let y = 0; y < height; y++) {
    const localY = ((y + 0.5) * geometry.height) / height;
    const middle = localY >= edge && localY <= geometry.height - edge;
    for (let x = 0; x < width; x++) {
      // Only the border band bends the backdrop. A sheet's large center is
      // already neutral; skip it in one jump instead of allocating normals for
      // every pixel during the water-drop entrance.
      if (middle && x === edgeColumns && width > edgeColumns * 2) x = width - edgeColumns;
      const offset = lensOffset(((x + 0.5) * geometry.width) / width, localY, geometry);
      const intensity = ((x + 0.5 - width / 2) * (y + 0.5 - height / 2)) / ((width * height) / 4);
      const factor = spectral === undefined ? 1 : 1 + intensity * spectral;
      const at = (y * width + x) * 4;
      pixels[at] = 128 + ((offset.x * factor) / normalization) * 127;
      pixels[at + 1] = 128 + ((offset.y * factor) / normalization) * 127;
    }
  }
  return { pixels, width, height };
}
