import { describe, expect, it } from 'vitest';
import { FloatingSpring } from './floating-physics';

describe('floating toolbar', () => {
  it('reaches the same position and speed after a long frame or several short ones', () => {
    const fast = new FloatingSpring();
    const slow = new FloatingSpring();
    fast.target = slow.target = 1;
    for (let i = 0; i < 15; i++) fast.step(0.016);
    slow.step(0.24);
    expect(slow.value).toBeCloseTo(fast.value, 8);
    expect(slow.velocity).toBeCloseTo(fast.velocity, 8);
    expect(slow.step(0.6)).toBe(true);
    expect(slow.value).toBe(1);
  });

  it('ignores a stale frame without jumping ahead or losing an interrupted movement', () => {
    const spring = new FloatingSpring();
    spring.target = 1;
    expect(spring.step(-0.055)).toBe(false);
    expect(spring.value).toBe(0);
    expect(spring.velocity).toBe(0);
    spring.step(0.016);
    const { value, velocity } = spring;
    expect(value).toBeGreaterThan(0);
    spring.target = 0;
    expect(spring.step(-0.01)).toBe(false);
    expect(spring.value).toBe(value);
    expect(spring.velocity).toBe(velocity);
  });
});
