import { beforeEach, expect, it, vi } from 'vitest';
import { createSurfaceBridge } from './capabilities';
import { call } from '../services/core';

vi.mock('../services/core', () => ({ call: vi.fn() }));
vi.mock('../stores/app', () => ({ useAppStore: { getState: () => ({}) } }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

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
