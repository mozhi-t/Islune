import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSurfaceBridge } from './capabilities';
import { call } from '../services/core';

vi.mock('../services/core', () => ({ call: vi.fn() }));
vi.mock('../stores/app', () => ({ useAppStore: { getState: () => ({}) } }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

it('binds every embedded request to the frame and rejects revoked access', async () => {
  const id = 'org.example.library';
  const owner = vi.fn(() => ({ id, name: 'Library', version: '1.0.0', enabled: true }));
  const granted = vi.fn(() => true);
  const bridge = createSurfaceBridge(id, owner, granted, () => {});
  await bridge.invoke('service_request', {
    pluginId: 'org.example.unrelated',
    operation: 'attachments.create',
    payload: { resourceId: 'entry' },
  });
  expect(call).toHaveBeenCalledWith('service_request', {
    pluginId: id,
    operation: 'attachments.create',
    payload: { resourceId: 'entry' },
  });
  granted.mockReturnValue(false);
  await expect(bridge.invoke('external_open', { url: 'https://example.org' })).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(1);
  bridge.dispose();
});

it('binds the fixed currency feed to the enabled subscription frame, including after permission changes', async () => {
  const id = 'official.subscriptions';
  const owner = vi.fn(() => ({ id, name: '订阅管理', version: '1.0.1', enabled: true }));
  const granted = vi.fn(() => true);
  const bridge = createSurfaceBridge(id, owner, granted, () => {});
  const other = createSurfaceBridge('org.example.other', owner, granted, () => {});
  const input = { operation: 'exchangeRates.latest', payload: {}, pluginId: id };
  const request = vi.fn(async () =>
    Response.json([
      { base: 'USD', quote: 'CNY', rate: 7, date: new Date().toISOString().slice(0, 10) },
    ]),
  );
  vi.stubGlobal('fetch', request);
  await expect(other.invoke('service_request', input)).rejects.toThrow('无权');
  expect(request).not.toHaveBeenCalled();
  await expect(bridge.invoke('service_request', input)).resolves.toMatchObject({
    CNY: { rate: 7 },
  });
  granted.mockReturnValue(false);
  await expect(bridge.invoke('service_request', input)).rejects.toThrow('无权');
  expect(request).toHaveBeenCalledTimes(1);
  expect(call).not.toHaveBeenCalled();
  bridge.dispose();
  other.dispose();
});
