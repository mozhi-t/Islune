/** Exact damped spring; interruptions retain position and velocity. */
export class FloatingSpring {
  value: number;
  velocity = 0;
  target: number;
  constructor(value = 0) {
    this.value = this.target = value;
  }
  step(seconds: number, response = 0.42, damping = 0.74) {
    const omega = (2 * Math.PI) / response;
    const frequency = omega * Math.sqrt(1 - damping * damping);
    const a = this.value - this.target;
    const b = (this.velocity + damping * omega * a) / frequency;
    const decay = Math.exp(-damping * omega * seconds);
    const sin = Math.sin(frequency * seconds);
    const cos = Math.cos(frequency * seconds);
    this.value = this.target + decay * (a * cos + b * sin);
    this.velocity =
      decay *
      ((b * frequency - damping * omega * a) * cos - (a * frequency + damping * omega * b) * sin);
    if (Math.abs(this.value - this.target) < 0.0005 && Math.abs(this.velocity) < 0.008) {
      this.value = this.target;
      this.velocity = 0;
      return true;
    }
    return false;
  }
}

/** Paint only the brief joining neck; circles retain real DOM backdrop lenses. */
export function paintLiquidBridge(canvas: HTMLCanvasElement, count: number, progress: number) {
  const width = 96;
  const height = count * 70 + 80;
  const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }
  const context = canvas.getContext('2d');
  if (!context) return;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  const gap = Math.max(0, progress) * 70;
  if (gap < 20 || gap > 66) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  const waist = Math.max(2, 23 * (1 - (gap - 20) / 50));
  for (let index = 0; index < count; index++) {
    const lower = height - 40 - index * gap;
    const upper = lower - gap;
    const top = upper + 28 * 0.55;
    const bottom = lower - 28 * 0.55;
    if (bottom <= top) continue;
    const mid = (top + bottom) / 2;
    const gradient = context.createLinearGradient(25, top, 72, bottom);
    gradient.addColorStop(0, dark ? 'rgba(211,230,255,.28)' : 'rgba(255,255,255,.7)');
    gradient.addColorStop(0.5, dark ? 'rgba(122,155,203,.12)' : 'rgba(221,232,250,.32)');
    gradient.addColorStop(1, dark ? 'rgba(233,243,255,.4)' : 'rgba(255,255,255,.85)');
    context.beginPath();
    context.moveTo(71, top);
    context.bezierCurveTo(48 + waist, mid, 48 + waist, mid, 71, bottom);
    context.lineTo(25, bottom);
    context.bezierCurveTo(48 - waist, mid, 48 - waist, mid, 25, top);
    context.closePath();
    context.fillStyle = gradient;
    context.fill();
    context.beginPath();
    context.moveTo(71, top);
    context.bezierCurveTo(48 + waist, mid, 48 + waist, mid, 71, bottom);
    context.moveTo(25, bottom);
    context.bezierCurveTo(48 - waist, mid, 48 - waist, mid, 25, top);
    context.strokeStyle = dark ? 'rgba(228,242,255,.42)' : 'rgba(255,255,255,.9)';
    context.lineWidth = 1;
    context.stroke();
  }
}
