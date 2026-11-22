const dissolveDuration = 1_300;
const previewFadeDuration = 220;
const maxSampleCells = 220_000;
const maxGrains = 38_000;
const delayBands = 12;
const delayRange = 0.4;

interface Grain {
  x: number;
  y: number;
  size: number;
  drift: number;
  fall: number;
  band: number;
  color: string;
}

function particleSource() {
  const canvas = document.createElement('canvas');
  canvas.width = 920;
  canvas.height = 660;
  const context = canvas.getContext('2d');
  if (!context) return canvas;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.translate(460, 316);
  context.strokeStyle = '#086ad8';
  context.lineWidth = 2.5;
  for (const [x, y, radius] of [
    [0, 0, 47],
    [-98, -36, 3],
    [94, -12, 5],
    [-82, 62, 4],
    [83, 60, 3],
  ]) {
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.stroke();
  }
  context.lineJoin = 'round';
  context.stroke(
    new Path2D('M 0,-29 L 23,-20 V -2 C 23,13 9,23 0,27 C -9,23 -23,13 -23,-2 V -20 Z'),
  );
  context.stroke(new Path2D('M -9,-1 L -3,5 L 10,-8'));
  return canvas;
}

export async function prepareStorageParticles(
  canvas: HTMLCanvasElement,
  preview: HTMLCanvasElement,
  bytes: ArrayBuffer,
) {
  const bitmap = await createImageBitmap(
    bytes.byteLength ? new Blob([bytes], { type: 'image/png' }) : particleSource(),
  );
  const context = canvas.getContext('2d', { alpha: true });
  const previewContext = preview.getContext('2d');
  const sample = document.createElement('canvas');
  const sampler = sample.getContext('2d', { willReadFrequently: true });
  if (!context || !sampler || !previewContext) {
    bitmap.close();
    return null;
  }

  const width = canvas.clientWidth || window.innerWidth;
  const height = canvas.clientHeight || window.innerHeight;
  const scale = Math.min(window.devicePixelRatio || 1, 1.5);
  const spacing = Math.max(2, Math.ceil(Math.sqrt((width * height) / maxSampleCells)));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  preview.width = canvas.width;
  preview.height = canvas.height;
  sample.width = Math.max(1, Math.ceil(width / spacing));
  sample.height = Math.max(1, Math.ceil(height / spacing));
  context.scale(scale, scale);
  previewContext.drawImage(bitmap, 0, 0, preview.width, preview.height);
  sampler.drawImage(bitmap, 0, 0, sample.width, sample.height);
  bitmap.close();

  const pixels = sampler.getImageData(0, 0, sample.width, sample.height).data;
  const grains: Grain[] = [];
  let eligible = 0;
  for (let row = 0; row < sample.height; row++) {
    for (let column = 0; column < sample.width; column++) {
      const offset = (row * sample.width + column) * 4;
      const red = pixels[offset];
      const green = pixels[offset + 1];
      const blue = pixels[offset + 2];
      const alpha = pixels[offset + 3];
      const saturation = Math.max(red, green, blue) - Math.min(red, green, blue);
      const left = column > 0 ? offset - 4 : offset;
      const right = column + 1 < sample.width ? offset + 4 : offset;
      const above = row > 0 ? offset - sample.width * 4 : offset;
      const below = row + 1 < sample.height ? offset + sample.width * 4 : offset;
      const contrast = Math.max(
        Math.abs(green - pixels[left + 1]),
        Math.abs(green - pixels[right + 1]),
        Math.abs(green - pixels[above + 1]),
        Math.abs(green - pixels[below + 1]),
      );
      // Preserve edges, lettering and color. The flat modal overlay fades with the preview.
      if (alpha < 36 || (saturation < 13 && contrast < 14) || Math.min(red, green, blue) >= 248)
        continue;
      // Keep sampling across the whole window when a frame has more detail than we can draw.
      eligible++;
      const index = eligible <= maxGrains ? grains.length : Math.floor(Math.random() * eligible);
      if (index >= maxGrains) continue;
      const delay = (column / sample.width) * 0.13 + Math.random() * 0.27;
      grains[index] = {
        x: (column + 0.35 + Math.random() * 0.3) * spacing,
        y: (row + 0.35 + Math.random() * 0.3) * spacing,
        size: 1.1 + Math.random() * 1.15,
        drift: (Math.random() - 0.36) * 130,
        fall: 12 + Math.random() * 76,
        band: Math.floor((delay / delayRange) * delayBands),
        color: `rgba(${(red >> 4) * 17}, ${(green >> 4) * 17}, ${(blue >> 4) * 17}, ${Math.ceil(alpha / 32) / 8})`,
      };
    }
  }

  // Nearby colors and start times share drawing state and motion calculations.
  const batches = Array.from({ length: delayBands }, () => new Map<string, Grain[]>());
  for (const grain of grains) {
    const band = batches[grain.band];
    const matching = band.get(grain.color);
    if (matching) matching.push(grain);
    else band.set(grain.color, [grain]);
  }

  return (onFinish: () => void) => {
    let started: number | undefined;
    let previewFade: Animation | undefined;
    let frame = 0;
    function draw(now: number) {
      if (!context) return;
      if (document.hidden) {
        frame = requestAnimationFrame(draw);
        return;
      }
      if (started === undefined) {
        started = now;
        previewFade = preview.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: previewFadeDuration,
          fill: 'forwards',
        });
        frame = requestAnimationFrame(draw);
        return;
      }
      const time = now - started;
      const elapsed = Math.min(time / dissolveDuration, 1);
      context.clearRect(0, 0, width, height);
      if (elapsed === 1) {
        context.globalAlpha = 1;
        onFinish();
        return;
      }
      const blend = Math.min(1, time / previewFadeDuration);
      for (const [band, colors] of batches.entries()) {
        const delay = (band * delayRange) / delayBands;
        const age = Math.max(0, (elapsed - delay) / (1 - delay));
        const travel = 1 - (1 - age) ** 2;
        const arc = Math.sin(age * Math.PI) * 0.19;
        const scale = 1 - age * 0.38;
        const fade = Math.max(0, (age - 0.23) / 0.77);
        context.globalAlpha = blend * (1 - fade ** 1.35);
        for (const [color, group] of colors) {
          context.fillStyle = color;
          for (const grain of group) {
            const size = grain.size * scale;
            context.fillRect(
              grain.x + grain.drift * travel + grain.fall * arc,
              grain.y + grain.fall * travel,
              size,
              size,
            );
          }
        }
      }
      context.globalAlpha = 1;
      frame = requestAnimationFrame(draw);
    }
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      previewFade?.cancel();
    };
  };
}
