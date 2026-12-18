// Reveal a local, square crop of the decoded image. No upload or simulated progress.
export function assemblePhoto(host: HTMLElement | null) {
  const image = host?.querySelector('img');
  if (!host || !image) return;
  let frame = 0;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.className = 'photo-grains';
  const stop = () => {
    cancelAnimationFrame(frame);
    canvas.remove();
    image.style.removeProperty('opacity');
  };
  const start = () => {
    const ctx = canvas.getContext('2d');
    const size = host.clientWidth;
    const crop = Math.min(image.naturalWidth, image.naturalHeight);
    if (!ctx || !crop || !size || document.hidden) return;
    const ratio = Math.min(window.devicePixelRatio, 2);
    canvas.width = canvas.height = Math.round(size * ratio);
    const source = document.createElement('canvas');
    source.width = source.height = canvas.width;
    const paper = source.getContext('2d');
    if (!paper) return;
    paper.drawImage(
      image,
      (image.naturalWidth - crop) / 2,
      (image.naturalHeight - crop) / 2,
      crop,
      crop,
      0,
      0,
      source.width,
      source.height,
    );
    const step = Math.ceil(2 * ratio);
    const grains: { x: number; y: number; delay: number; drift: number }[] = [];
    for (let y = 0; y < source.height; y += step)
      for (let x = 0; x < source.width; x += step) {
        grains.push({
          x,
          y,
          delay: (x / source.width) * 0.55 + Math.random() * 0.2,
          drift: (Math.random() - 0.5) * size * 0.32 * ratio,
        });
      }
    host.append(canvas);
    image.style.opacity = '0';
    const begin = performance.now();
    const draw = (now: number) => {
      const progress = (now - begin) / 420;
      if (progress >= 1 || document.hidden) return stop();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const { x, y, delay, drift } of grains) {
        if (progress < delay) continue;
        const phase = Math.min(1, (progress - delay) * 4);
        const distance = (1 - phase) ** 2;
        ctx.globalAlpha = phase;
        ctx.drawImage(
          source,
          x,
          y,
          step,
          step,
          x + distance * step * 4,
          y + distance * drift,
          step,
          step,
        );
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
  };
  if (image.complete) start();
  else image.addEventListener('load', start, { once: true });
  return () => {
    image.removeEventListener('load', start);
    stop();
  };
}
