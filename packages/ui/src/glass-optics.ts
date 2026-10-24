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

/** Build once per geometry, never during pointer animation. At most 512×256 pixels. */
export function lensMap(geometry: LensGeometry) {
  const ratio = Math.min(geometry.sampling ?? 1, 512 / geometry.width, 256 / geometry.height);
  const width = Math.max(1, Math.ceil(geometry.width * ratio));
  const height = Math.max(1, Math.ceil(geometry.height * ratio));
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = lensOffset(
        ((x + 0.5) * geometry.width) / width,
        ((y + 0.5) * geometry.height) / height,
        geometry,
      );
      const spectral = geometry.dispersion;
      const intensity = ((x + 0.5 - width / 2) * (y + 0.5 - height / 2)) / ((width * height) / 4);
      const factor = spectral === undefined ? 1 : 1 + intensity * spectral;
      const normalization = (geometry.amount || 1) * (spectral === undefined ? 1 : 2);
      const at = (y * width + x) * 4;
      pixels[at] = 128 + ((offset.x * factor) / normalization) * 127;
      pixels[at + 1] = 128 + ((offset.y * factor) / normalization) * 127;
      pixels[at + 2] = 128;
      pixels[at + 3] = 255;
    }
  }
  return { pixels, width, height };
}
