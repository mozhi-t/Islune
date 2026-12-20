import { afterEach, expect, it, vi } from 'vitest';
import { invokePlugin, web } from './index';

afterEach(() => vi.unstubAllGlobals());

it('reports a missing host without trying to use the WASM transport in a browser', async () => {
  await expect(invokePlugin('render')).rejects.toMatchObject({ code: 'HOST_UNAVAILABLE' });
});

it('uses only the window-bound bridge and forwards plugin data and errors', async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce({ value: 42 })
    .mockRejectedValueOnce(new Error('拒绝'));
  vi.stubGlobal('IsluneHost', Object.freeze({ invoke }));
  await expect(invokePlugin('save', { value: 42 })).resolves.toEqual({ value: 42 });
  expect(invoke).toHaveBeenCalledWith('save', { value: 42 });
  await expect(invokePlugin('save')).rejects.toThrow('拒绝');
});

it('uses the same permission checks and operation names as WASM', async () => {
  const invoke = vi.fn((name, req) => {
    expect(name).toBe('host.request');
    expect(req.pluginId).toBeUndefined();
    return {
      apiVersion: '1.x',
      requestId: req.requestId,
      ok: req.operation === 'database.transaction',
      data: [{ id: 'a', version: 1 }],
      error: { code: 'PERMISSION_DENIED', message: '拒绝' },
    };
  });
  vi.stubGlobal('IsluneHost', { invoke });
  await expect(
    web.database.transaction([{ operation: 'insert', table: 'bins', values: { id: 'a' } }]),
  ).resolves.toEqual([{ id: 'a', version: 1 }]);
  await expect(web.storage.get('theme')).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
});
