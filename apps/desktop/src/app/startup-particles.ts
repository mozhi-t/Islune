import { sampleParticleGrains, type ParticleGrain } from './particle-grains';

const duration = 1_100;
const brandFade = 180;
const workspaceFadeStart = 740;
const maxGrains = 4_800;

function paintSvg(context: CanvasRenderingContext2D, svg: SVGSVGElement) {
  for (const shape of svg.querySelectorAll<SVGGeometryElement>(
    'path, circle, ellipse, rect, line',
  )) {
    const matrix = shape.getScreenCTM();
    if (!matrix) continue;
    const style = getComputedStyle(shape);
    const path = new Path2D(shape.getAttribute('d') ?? undefined);
    if (shape instanceof SVGCircleElement) {
      path.arc(
        shape.cx.baseVal.value,
        shape.cy.baseVal.value,
        shape.r.baseVal.value,
        0,
        Math.PI * 2,
      );
    } else if (shape instanceof SVGEllipseElement) {
      path.ellipse(
        shape.cx.baseVal.value,
        shape.cy.baseVal.value,
        shape.rx.baseVal.value,
        shape.ry.baseVal.value,
        0,
        0,
        Math.PI * 2,
      );
    } else if (shape instanceof SVGRectElement) {
      path.rect(
        shape.x.baseVal.value,
        shape.y.baseVal.value,
        shape.width.baseVal.value,
        shape.height.baseVal.value,
      );
    } else if (shape instanceof SVGLineElement) {
      path.moveTo(shape.x1.baseVal.value, shape.y1.baseVal.value);
      path.lineTo(shape.x2.baseVal.value, shape.y2.baseVal.value);
    }

    context.save();
    context.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
    const opacity = context.globalAlpha * Number(style.opacity);
    if (style.fill !== 'none') {
      context.globalAlpha = opacity * Number(style.fillOpacity);
      context.fillStyle = style.fill;
      context.fill(path);
    }
    if (style.stroke !== 'none' && parseFloat(style.strokeWidth) > 0) {
      context.globalAlpha = opacity * Number(style.strokeOpacity);
      context.strokeStyle = style.stroke;
      context.lineWidth = parseFloat(style.strokeWidth);
      context.stroke(path);
    }
    context.restore();
  }
}

function paintText(
  context: CanvasRenderingContext2D,
  range: Range,
  text: Text,
  style: CSSStyleDeclaration,
) {
  const label = text.data.trim();
  if (!label) return;
  range.selectNodeContents(text);
  const lines = range.getClientRects();
  context.fillStyle = style.color;
  if (lines.length === 1) {
    const line = lines[0];
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent } =
      context.measureText(label);
    context.fillText(label, line.left, line.top + (line.height + ascent - descent) / 2, line.width);
  } else {
    for (const { left, top, width, height } of lines) {
      context.fillRect(left, top + height * 0.58, width, 1.5);
    }
  }
}

// Trace the real first screen's visible contours and labels, including its active theme.
function sampleSurface(surface: HTMLElement, bounds: DOMRect, spacing: number) {
  const sample = document.createElement('canvas');
  sample.width = Math.ceil(bounds.width / spacing);
  sample.height = Math.ceil(bounds.height / spacing);
  const context = sample.getContext('2d', { willReadFrequently: true });
  if (!context) return [];
  context.scale(1 / spacing, 1 / spacing);
  context.translate(-bounds.left, -bounds.top);
  const range = document.createRange();
  let remaining = 1_600;

  function paint(element: Element, pen: CanvasRenderingContext2D) {
    if (remaining-- <= 0 || element.matches('script, style, template, [hidden]')) return;
    const style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0)
      return;
    const box = element.getBoundingClientRect();
    if (
      box.width > 0 &&
      box.height > 0 &&
      (box.right <= bounds.left ||
        box.left >= bounds.right ||
        box.bottom <= bounds.top ||
        box.top >= bounds.bottom)
    )
      return;

    pen.save();
    pen.globalAlpha *= Number(style.opacity);
    if (element instanceof SVGSVGElement) {
      paintSvg(pen, element);
    } else {
      if (box.width > 0 && box.height > 0 && element !== surface) {
        const filled = style.backgroundColor !== 'rgba(0, 0, 0, 0)';
        const outlined = parseFloat(style.borderTopWidth) > 0;
        if (filled || outlined || element.matches('canvas, iframe, img')) {
          const alpha = pen.globalAlpha;
          pen.globalAlpha *= 0.38;
          pen.strokeStyle = style.color;
          pen.lineWidth = Math.max(1.8, parseFloat(style.borderTopWidth));
          pen.beginPath();
          pen.roundRect(
            box.left,
            box.top,
            box.width,
            box.height,
            parseFloat(style.borderTopLeftRadius) || 0,
          );
          pen.stroke();
          pen.globalAlpha = alpha;
        }
        if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
          pen.beginPath();
          pen.rect(box.left, box.top, box.width, box.height);
          pen.clip();
        }
      }
      for (const child of element.childNodes) {
        if (remaining <= 0) break;
        if (child instanceof Element) paint(child, pen);
        else if (child instanceof Text) paintText(pen, range, child, style);
      }
    }
    pen.restore();
  }

  paint(surface, context);
  return sampleParticleGrains(
    context.getImageData(0, 0, sample.width, sample.height),
    spacing,
    maxGrains,
    { transparent: true },
  ).map((grain) => ({ ...grain, x: grain.x + bounds.left, y: grain.y + bounds.top }));
}

function createFlights(from: ParticleGrain[], to: ParticleGrain[], width: number) {
  return to.map((target) => {
    const start = from[Math.floor(Math.random() * from.length)];
    const drift = (Math.random() - 0.38) * 132;
    const fall = 16 + Math.random() * 76;
    return { start, target, drift, fall, delay: (start.x / width) * 0.06 + Math.random() * 0.19 };
  });
}

export function playStartupParticles(
  canvas: HTMLCanvasElement,
  scene: HTMLElement,
  brand: HTMLElement,
  background: HTMLElement,
  workspace: HTMLElement,
  onFinish: () => void,
) {
  const viewport = scene.getBoundingClientRect();
  const { width, height } = viewport;
  const context = canvas.getContext('2d');
  if (!context || !width || !height) return;

  const spacing = Math.max(2, Math.ceil(Math.sqrt((width * height) / 220_000)));
  const brandBox = brand.getBoundingClientRect();
  const sourceBounds = new DOMRect(
    brandBox.left - 36,
    brandBox.top - 36,
    brandBox.width + 72,
    brandBox.height + 72,
  );
  let source: ParticleGrain[];
  let target: ParticleGrain[];
  try {
    source = sampleSurface(brand, sourceBounds, 2);
    target = sampleSurface(workspace, viewport, spacing);
  } catch {
    return;
  }
  if (!source.length || !target.length) return;
  const flights = createFlights(source, target, width);
  const scale = Math.min(devicePixelRatio || 1, 1.5, Math.sqrt(3_000_000 / (width * height)));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.scale(scale, scale);
  context.translate(-viewport.left, -viewport.top);

  let frame = 0;
  let start: number | undefined;
  const fades: Animation[] = [];
  const fade = [{ opacity: 1 }, { opacity: 0 }];
  const finish = () => {
    cancelAnimationFrame(frame);
    onFinish();
  };

  function draw(now: number) {
    if (!context) return;
    if (start === undefined) {
      start = now;
      fades.push(
        brand.animate(fade, { duration: brandFade, fill: 'forwards' }),
        background.animate(fade, {
          delay: workspaceFadeStart,
          duration: 280,
          easing: 'ease',
          fill: 'forwards',
        }),
      );
    }
    const elapsed = now - start;
    if (elapsed >= duration) {
      finish();
      return;
    }

    context.clearRect(viewport.left, viewport.top, width, height);
    const visibility = Math.min(1, elapsed / brandFade, (duration - elapsed) / 260);
    for (const { start, target, drift, fall, delay } of flights) {
      const age = Math.min(1, Math.max(0, (elapsed / (duration - 120) - delay) / (1 - delay)));
      const travel = age ** 2 * (3 - 2 * age);
      const arc = Math.sin(age * Math.PI) * (1 - age);
      const x = start.x + (target.x - start.x) * travel + drift * arc;
      const y = start.y + (target.y - start.y) * travel + fall * arc;
      const size = start.size + (target.size - start.size) * travel;
      const colorBlend = Math.min(1, Math.max(0, (age - 0.3) / 0.4));
      if (colorBlend < 1) {
        context.fillStyle = start.color;
        context.globalAlpha = visibility * (1 - colorBlend);
        context.fillRect(x, y, size, size);
      }
      if (colorBlend > 0) {
        context.fillStyle = target.color;
        context.globalAlpha = visibility * colorBlend;
        context.fillRect(x, y, size, size);
      }
    }
    context.globalAlpha = 1;
    frame = requestAnimationFrame(draw);
  }

  window.addEventListener('resize', finish, { once: true });
  frame = requestAnimationFrame(draw);
  return () => {
    window.removeEventListener('resize', finish);
    cancelAnimationFrame(frame);
    fades.forEach((animation) => animation.cancel());
  };
}
