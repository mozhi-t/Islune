import { sampleParticleGrains } from './particle-grains';

// Use the same transformed paths as the visible clock hands, icons and landscape.
function paintVector(ctx: CanvasRenderingContext2D, svg: SVGSVGElement) {
  for (const shape of svg.querySelectorAll<SVGGeometryElement>('path,circle,line')) {
    const matrix = shape.getScreenCTM();
    if (!matrix) continue;
    const path = new Path2D(shape.getAttribute('d') ?? '');
    if (shape instanceof SVGCircleElement) {
      path.arc(
        shape.cx.baseVal.value,
        shape.cy.baseVal.value,
        shape.r.baseVal.value,
        0,
        Math.PI * 2,
      );
    } else if (shape instanceof SVGLineElement) {
      path.moveTo(shape.x1.baseVal.value, shape.y1.baseVal.value);
      path.lineTo(shape.x2.baseVal.value, shape.y2.baseVal.value);
    }
    const style = getComputedStyle(shape);
    ctx.save();
    ctx.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
    ctx.globalAlpha = Number(style.opacity);
    if (style.fill !== 'none') {
      ctx.fillStyle = style.fill;
      ctx.fill(path);
    }
    if (style.stroke !== 'none') {
      ctx.strokeStyle = style.stroke;
      ctx.lineWidth = parseFloat(style.strokeWidth);
      ctx.stroke(path);
    }
    ctx.restore();
  }
}

// Build a local colour mask. Never read a plugin document or capture the surrounding desktop.
function sampleTile(node: HTMLElement, box: DOMRect) {
  const sample = document.createElement('canvas');
  const spacing = Math.max(2, Math.ceil(Math.sqrt((box.width * box.height) / 24000)));
  sample.width = Math.ceil(box.width / spacing);
  sample.height = Math.ceil(box.height / spacing);
  const ctx = sample.getContext('2d');
  if (!ctx) return [];
  ctx.scale(1 / spacing, 1 / spacing);
  ctx.beginPath();
  ctx.roundRect(0, 0, box.width, box.height, Math.min(20, box.width / 3));
  ctx.clip();
  const accent = node.querySelector('strong svg, .year-grid i');
  ctx.fillStyle = accent ? getComputedStyle(accent).color : '#086ad8';
  ctx.globalAlpha = 0.18;
  ctx.fillRect(0, 0, box.width, box.height);
  ctx.translate(-box.x, -box.y);
  for (const element of node.querySelectorAll<Element>(
    'img,svg,.year-grid i,.personal-text span,.bar i,.verse-sun,iframe,strong,small,b,time,button:not(.tile-action),.month-grid span,.verse span,.status-value',
  )) {
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const style = getComputedStyle(element);
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = style.color;
    if (
      element instanceof HTMLImageElement &&
      element.complete &&
      element.naturalWidth &&
      element.src.startsWith('data:image/')
    ) {
      ctx.drawImage(element, rect.x, rect.y, rect.width, rect.height);
    } else if (element.tagName === 'IFRAME') {
      // An opaque plugin surface is represented by the outline of its rows.
      for (let y = rect.y + 10; y < rect.bottom - 5; y += 25) {
        ctx.globalAlpha = 0.45;
        ctx.fillRect(rect.x + 15, y, rect.width * 0.55, 4);
      }
    } else if (element instanceof SVGSVGElement) {
      paintVector(ctx, element);
    } else if (element.tagName === 'I') {
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    } else {
      ctx.textBaseline = 'middle';
      ctx.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
      ctx.fillText(element.textContent ?? '', rect.x, rect.y + rect.height / 2, rect.width);
    }
  }
  return sampleParticleGrains(ctx.getImageData(0, 0, sample.width, sample.height), spacing, 3200, {
    transparent: true,
  });
}

export function prepareCardDissolve(node: HTMLElement) {
  // A visual effect must never interrupt deletion.
  try {
    return prepare(node);
  } catch {
    return undefined;
  }
}
function prepare(node: HTMLElement) {
  if (
    document.hidden ||
    node.closest('.reduce-motion') ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return;
  const box = node.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'widget-particles';
  canvas.setAttribute('aria-hidden', 'true');
  const context = canvas.getContext('2d');
  if (!context) return;
  const width = box.width + 156,
    height = box.height + 94;
  const ratio = Math.min(devicePixelRatio, 1.5);
  canvas.width = Math.ceil(width * ratio);
  canvas.height = Math.ceil(height * ratio);
  Object.assign(canvas.style, {
    left: box.x - 52 + 'px',
    top: box.y - 4 + 'px',
    width: width + 'px',
    height: height + 'px',
  });
  context.scale(ratio, ratio);
  const grains = sampleTile(node, box).map((g) => ({
    ...g,
    delay: (g.x / box.width) * 0.13 + Math.random() * 0.27,
    drift: (Math.random() - 0.36) * 120,
    fall: 12 + Math.random() * 70,
  }));
  return () => {
    if (document.hidden) return;
    document.body.append(canvas);
    const start = performance.now();
    let frame = 0;
    function stop() {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', stop);
      canvas.remove();
    }
    const draw = (time: number) => {
      const progress = Math.max(0, (time - start) / 640);
      if (progress >= 1) return stop();
      context.clearRect(0, 0, width, height);
      for (const grain of grains) {
        const age = Math.max(0, (progress - grain.delay) / (1 - grain.delay));
        const travel = 1 - (1 - age) ** 2;
        const size = grain.size * (1 - age * 0.38);
        context.globalAlpha = 1 - Math.max(0, (age - 0.23) / 0.77) ** 1.35;
        context.fillStyle = grain.color;
        context.fillRect(
          52 + grain.x + grain.drift * travel + grain.fall * Math.sin(age * Math.PI) * 0.19,
          4 + grain.y + grain.fall * travel,
          size,
          size,
        );
      }
      frame = requestAnimationFrame(draw);
    };
    document.addEventListener('visibilitychange', stop);
    draw(start);
  };
}
