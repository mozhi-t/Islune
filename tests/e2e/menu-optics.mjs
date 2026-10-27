// Execute these self-contained probes inside Chromium or the real Windows WebView.
export function observeMenuOpening() {
  const backdrop = document.createElement('div');
  backdrop.dataset.menuOpticsBackdrop = '';
  Object.assign(backdrop.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '1000',
    pointerEvents: 'none',
    backgroundImage: 'repeating-linear-gradient(90deg,#132e56 0 3px,#ffffff 3px 6px)',
  });
  document.body.append(backdrop);
  window.menuOpticsReady = new Promise((resolve, reject) => {
    const started = performance.now();
    const sample = () => {
      const lens = document.querySelector('.floating-menu[data-state="open"] .floating-menu-lens');
      const animation = lens
        ?.getAnimations()
        .find((animation) => animation.effect.getKeyframes().some((frame) => frame.transform));
      if (animation) {
        // Motion can use separate WAAPI animations for scale and opacity. Freeze
        // both, so screenshot latency cannot finish the opacity before sampling.
        for (const track of lens.getAnimations()) {
          track.pause();
          track.currentTime = 60;
        }
        lens.parentElement.querySelector('.floating-menu-interior').style.visibility = 'hidden';
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const { x, y, width, height } = lens.getBoundingClientRect();
            const style = getComputedStyle(lens);
            resolve({
              bounds: { x, y, width, height },
              viewportWidth: innerWidth,
              opacity: Number(style.opacity),
              transform: style.transform,
              filter: style.backdropFilter,
              background: style.backgroundColor,
              refraction: [
                ...document
                  .getElementById(lens.dataset.glassFilterId)
                  .querySelectorAll('[data-refraction]'),
              ].map((node) => Number(node.getAttribute('scale'))),
            });
          }),
        );
      } else if (performance.now() - started < 3000) requestAnimationFrame(sample);
      else reject(new Error('The menu must expose its actual opening animation'));
    };
    requestAnimationFrame(sample);
  });
}

export async function menuBlurDifference({ soft, sharp, bounds, viewportWidth }) {
  const pixels = async (source) => {
    const blob = new Blob([Uint8Array.from(atob(source), (character) => character.charCodeAt(0))], {
      type: 'image/png',
    });
    const bitmap = await createImageBitmap(blob);
    const scale = bitmap.width / viewportWidth;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor((bounds.width - 24) * scale));
    canvas.height = Math.max(1, Math.floor((bounds.height - 24) * scale));
    const context = canvas.getContext('2d');
    context.drawImage(
      bitmap,
      (bounds.x + 12) * scale,
      (bounds.y + 12) * scale,
      canvas.width,
      canvas.height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    bitmap.close();
    return context.getImageData(0, 0, canvas.width, canvas.height).data;
  };
  const a = await pixels(soft),
    b = await pixels(sharp);
  let difference = 0;
  for (let index = 0; index < a.length; index += 4)
    for (let channel = 0; channel < 3; channel++)
      difference += Math.abs(a[index + channel] - b[index + channel]);
  return difference / ((a.length / 4) * 3);
}

// A uniform backdrop must stay uniform across the former 18px tile/center join.
// Ignore the outer rim, whose refraction and highlight are intentionally visible.
export async function menuSeamDifference({ source, bounds, viewportWidth }) {
  const bitmap = await createImageBitmap(
    new Blob([Uint8Array.from(atob(source), (character) => character.charCodeAt(0))], {
      type: 'image/png',
    }),
  );
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bounds.width);
  canvas.height = Math.round(bounds.height);
  const context = canvas.getContext('2d');
  const scale = bitmap.width / viewportWidth;
  context.drawImage(
    bitmap,
    bounds.x * scale,
    bounds.y * scale,
    bounds.width * scale,
    bounds.height * scale,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  bitmap.close();
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let difference = 0,
    count = 0;
  for (let y = 24; y < canvas.height - 24; y++) {
    const middle = (y * canvas.width + Math.floor(canvas.width / 2)) * 4;
    for (const x of [
      15,
      17,
      18,
      19,
      21,
      canvas.width - 16,
      canvas.width - 18,
      canvas.width - 19,
      canvas.width - 20,
      canvas.width - 22,
    ]) {
      const offset = (y * canvas.width + x) * 4;
      for (let channel = 0; channel < 3; channel++)
        difference += Math.abs(pixels[offset + channel] - pixels[middle + channel]);
      count += 3;
    }
  }
  return difference / count;
}
