import { afterEach, expect, it, vi } from 'vitest';
import { getPluginDevice } from './device';

afterEach(() => vi.unstubAllGlobals());

it('selects a device by the host marker independently of screen size', () => {
  expect(getPluginDevice()).toBe('desktop');
  const dataset: Record<string, string> = {};
  vi.stubGlobal('document', { documentElement: { dataset } });
  vi.stubGlobal('innerWidth', 320);
  expect(getPluginDevice()).toBe('desktop');
  dataset.isluneDevice = 'mobile';
  vi.stubGlobal('innerWidth', 1280);
  expect(getPluginDevice()).toBe('mobile');
  dataset.isluneDevice = 'desktop';
  expect(getPluginDevice()).toBe('desktop');
});
