export interface ParticleGrain {
  x: number;
  y: number;
  size: number;
  color: string;
}

export function sampleParticleGrains(
  image: ImageData,
  spacing: number,
  limit: number,
  { transparent = false } = {},
) {
  const { data: pixels, width, height } = image;
  const grains: ParticleGrain[] = [];
  let eligible = 0;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const offset = (row * width + column) * 4;
      const red = pixels[offset];
      const green = pixels[offset + 1];
      const blue = pixels[offset + 2];
      const alpha = pixels[offset + 3];
      if (alpha < 36) continue;
      if (!transparent) {
        const saturation = Math.max(red, green, blue) - Math.min(red, green, blue);
        const left = column > 0 ? offset - 4 : offset;
        const right = column + 1 < width ? offset + 4 : offset;
        const above = row > 0 ? offset - width * 4 : offset;
        const below = row + 1 < height ? offset + width * 4 : offset;
        const contrast = Math.max(
          Math.abs(green - pixels[left + 1]),
          Math.abs(green - pixels[right + 1]),
          Math.abs(green - pixels[above + 1]),
          Math.abs(green - pixels[below + 1]),
        );
        // Keep text, edges and accents on an opaque frame.
        if ((saturation < 13 && contrast < 14) || Math.min(red, green, blue) >= 248) continue;
      }
      // Keep sampling across the entire surface even after reaching the draw budget.
      eligible++;
      const index = eligible <= limit ? grains.length : Math.floor(Math.random() * eligible);
      if (index >= limit) continue;
      grains[index] = {
        x: (column + 0.35 + Math.random() * 0.3) * spacing,
        y: (row + 0.35 + Math.random() * 0.3) * spacing,
        size: 1.1 + Math.random() * 1.15,
        color: `rgba(${(red >> 4) * 17}, ${(green >> 4) * 17}, ${(blue >> 4) * 17}, ${Math.ceil(alpha / 32) / 8})`,
      };
    }
  }
  return grains;
}
