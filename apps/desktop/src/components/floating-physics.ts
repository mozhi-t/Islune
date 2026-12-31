/** Exact damped spring; interruptions retain position and velocity. */
export class FloatingSpring {
  value: number;
  velocity = 0;
  target: number;
  constructor(value = 0) {
    this.value = this.target = value;
  }
  step(seconds: number, response = 0.42, damping = 0.74) {
    // The first frame timestamp can precede the click that opened the toolbar.
    // Integrating backwards makes the tools and the tour frame jump out and back.
    if (seconds <= 0) return this.value === this.target && this.velocity === 0;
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
