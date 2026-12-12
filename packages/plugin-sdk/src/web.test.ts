import { afterEach, expect, it, vi } from 'vitest';
import { invokePlugin } from './web';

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
