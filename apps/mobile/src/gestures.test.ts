import { describe, expect, it } from 'vitest';
import { adjacentSection, defaultGestures, dockGesture, resolveGestures } from './gestures';

describe('phone dock gestures', () => {
  it('rejects jitter, ambiguous drags and downward swipes', () => {
    for (const [dx, dy] of [
      [0, 0],
      [-43, 4],
      [58, -48],
      [-85, 85],
      [0, 80],
    ]) {
      expect(dockGesture(dx, dy)).toBeUndefined();
    }
    expect(dockGesture(-44, 5)).toBe('left');
    expect(dockGesture(80, -10)).toBe('right');
    expect(dockGesture(18, -65)).toBe('up');
  });

  it('uses a known action per direction, ignoring unsupported saved values', () => {
    expect(resolveGestures(null)).toEqual(defaultGestures);
    expect(
      resolveGestures(
        JSON.parse('{"left":"constructor","right":"future","enabled":false,"up":"capture"}'),
      ),
    ).toEqual({
      ...defaultGestures,
      enabled: false,
      up: 'capture',
    });
  });

  it('respects hidden Home and does not wrap around the ends', () => {
    expect(adjacentSection('home', false, false)).toBeUndefined();
    expect(adjacentSection('home', true, false)).toBe('apps');
    expect(adjacentSection('apps', true, true)).toBe('settings');
    expect(adjacentSection('apps', false, true)).toBeUndefined();
    expect(adjacentSection('settings', true, false)).toBeUndefined();
    expect(adjacentSection('settings', false, false)).toBe('apps');
  });
});
