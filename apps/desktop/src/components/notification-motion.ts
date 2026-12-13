import { sampleParticleGrains } from '../app/particle-grains';

function visibleRows(list: HTMLElement) {
  const bounds = list.getBoundingClientRect();
  const rows = [];
  for (const node of list.children) {
    if (!(node instanceof HTMLElement)) continue;
    const rect = node.getBoundingClientRect();
    if (rect.top >= bounds.bottom) break;
    if (rect.bottom > bounds.top) rows.push({ node, rect });
  }
  return { bounds, rows };
}

// Copies are inert and live only for the duration of the transition.
function copyRows({ bounds, rows }: ReturnType<typeof visibleRows>) {
  const layer = document.createElement('div');
  layer.className = 'notice-overlay';
  layer.inert = true;
  layer.setAttribute('aria-hidden', 'true');
  for (const { node, rect } of rows) {
    const copy = node.cloneNode(true) as HTMLElement;
    copy.removeAttribute('id');
    copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    Object.assign(copy.style, {
      position: 'absolute',
      left: rect.left - bounds.left + 'px',
      top: rect.top - bounds.top + 'px',
      width: rect.width + 'px',
      height: rect.height + 'px',
    });
    layer.append(copy);
  }
  return layer;
}

export function prepareNoticeSlide(list: HTMLElement, direction: number) {
  const frame = visibleRows(list);
  const layer = copyRows(frame);
  return (next: HTMLElement) => {
    const incoming = visibleRows(next).rows;
    next.parentElement?.append(layer);
    const offset = direction * frame.bounds.width;
    const stagger = 46;
    const enterDelay = 60;
    const slide = (node: Element, from: number, to: number, delay: number) =>
      node.animate([{ translate: from + 'px' }, { translate: to + 'px' }], {
        duration: 330,
        delay,
        easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
        fill: 'both',
      });
    const animations = [
      ...Array.from(layer.children, (node, i) => slide(node, 0, -offset, i * stagger)),
      ...incoming.map(({ node }, i) => slide(node, offset, 0, i * stagger + enterDelay)),
    ];
    const stop = () => {
      layer.remove();
      animations.forEach((animation) => animation.cancel());
    };
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(stop);
    return stop;
  };
}

// Rasterize only the card's visible ink, without capturing the desktop or other windows.
function sampleCard(node: HTMLElement, rect: DOMRect, bounds: DOMRect) {
  const top = Math.max(rect.top, bounds.top);
  const height = Math.min(rect.bottom, bounds.bottom) - top;
  const sample = document.createElement('canvas');
  const spacing = 2;
  sample.width = Math.ceil(rect.width / spacing);
  sample.height = Math.ceil(height / spacing);
  const ctx = sample.getContext('2d', { willReadFrequently: true });
  if (!ctx || !sample.width || !sample.height) return [];
  ctx.scale(1 / spacing, 1 / spacing);
  ctx.translate(-rect.left, -top);
  ctx.textBaseline = 'middle';
  for (const el of node.querySelectorAll<HTMLElement>(
    '.notice-message strong, .notice-message span, time, .notice-action, .notice-icon, [data-slot="progress-bar-fill"]',
  )) {
    const box = el.getBoundingClientRect();
    if (box.bottom <= top || box.top >= bounds.bottom) continue;
    const style = getComputedStyle(el);
    ctx.fillStyle = style.color;
    if (el.matches('.notice-icon')) {
      ctx.beginPath();
      ctx.arc(box.left + box.width / 2, box.top + box.height / 2, box.width / 2, 0, 2 * Math.PI);
      ctx.globalAlpha = 0.45;
      ctx.fill();
      ctx.globalAlpha = 1;
    } else if (el.hasAttribute('data-slot')) {
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(box.left, box.top, box.width, box.height);
    } else {
      ctx.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
      const line = parseFloat(style.lineHeight) || box.height;
      const padding = parseFloat(style.paddingLeft);
      let y = box.top + line / 2 + parseFloat(style.paddingTop);
      let text = '';
      for (const char of el.innerText) {
        if (char === '\n' || ctx.measureText(text + char).width > box.width) {
          if (y >= top - line) ctx.fillText(text, box.left + padding, y);
          text = '';
          y += line;
          if (y > bounds.bottom + line) break;
        }
        if (char !== '\n') text += char;
      }
      ctx.fillText(text, box.left + padding, y);
    }
  }
  const pixels = ctx.getImageData(0, 0, sample.width, sample.height);
  return sampleParticleGrains(pixels, spacing, 1200, { transparent: true }).map((grain) => ({
    ...grain,
    x: grain.x + rect.left - bounds.left,
    y: grain.y + top - bounds.top,
    delay: (grain.x / rect.width) * 0.13 + Math.random() * 0.27,
    drift: (Math.random() - 0.36) * 92,
    fall: 10 + Math.random() * 52,
  }));
}

export async function dissolveNotices(list: HTMLElement, ids: Set<string>, signal: AbortSignal) {
  const { bounds, rows } = visibleRows(list);
  const targets = rows.filter(({ node }) => ids.has(node.dataset.noticeId ?? ''));
  if (!targets.length || signal.aborted || document.hidden) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'notice-overlay';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const scale = Math.min(devicePixelRatio, 1.5);
  canvas.width = Math.round(bounds.width * scale);
  canvas.height = Math.round(bounds.height * scale);
  ctx.scale(scale, scale);
  const batches = targets.map(({ node, rect }) => sampleCard(node, rect, bounds));
  const layer = copyRows({ bounds, rows: targets });
  list.parentElement?.append(layer, canvas);
  const stagger = 68;
  const duration = 460;
  const start = performance.now();
  Array.from(layer.children).forEach((copy, i) => {
    // Remove each copy as soon as its fade ends, before the last grains settle.
    const fade = copy.animate([{ opacity: 1 }, { opacity: 0 }], {
      delay: i * stagger,
      duration: 130,
      fill: 'forwards',
    });
    fade.onfinish = () => copy.remove();
  });
  await new Promise<void>((resolve) => {
    let frame = 0;
    const finish = () => {
      cancelAnimationFrame(frame);
      layer.remove();
      canvas.remove();
      signal.removeEventListener('abort', finish);
      document.removeEventListener('visibilitychange', finish);
      resolve();
    };
    const draw = (now: number) => {
      ctx.clearRect(0, 0, bounds.width, bounds.height);
      const elapsed = now - start;
      if (elapsed >= duration + stagger * (batches.length - 1)) return finish();
      batches.forEach((grains, index) => {
        const progress = (elapsed - index * stagger) / duration;
        if (progress < 0 || progress > 1) return;
        const blend = Math.min(1, progress * 4);
        for (const grain of grains) {
          const age = Math.max(0, (progress - grain.delay) / (1 - grain.delay));
          const travel = 1 - (1 - age) ** 2;
          const arc = Math.sin(age * Math.PI) * 0.19;
          const size = grain.size * (1 - age * 0.38);
          ctx.globalAlpha = blend * (1 - Math.max(0, (age - 0.23) / 0.77) ** 1.35);
          ctx.fillStyle = grain.color;
          ctx.fillRect(
            grain.x + grain.drift * travel + grain.fall * arc,
            grain.y + grain.fall * travel,
            size,
            size,
          );
        }
      });
      frame = requestAnimationFrame(draw);
    };
    signal.addEventListener('abort', finish);
    document.addEventListener('visibilitychange', finish);
    frame = requestAnimationFrame(draw);
  });
}
