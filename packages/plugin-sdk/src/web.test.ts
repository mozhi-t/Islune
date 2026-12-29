import { afterEach, expect, it, vi } from 'vitest';
import { createSurfaceClient, invokePlugin, web } from './index';

afterEach(() => vi.unstubAllGlobals());

it('lists and fetches a single remote file via the bound window', async () => {
  const invoke = vi.fn((entry, req) => {
    expect(entry).toBe('host.request');
    expect(req.pluginId).toBeUndefined();
    return { apiVersion: '1.x', requestId: req.requestId, ok: true, data: null };
  });
  vi.stubGlobal('IsluneHost', { invoke });
  await web.pluginData.listRemote('files', { offset: 10 });
  await web.pluginData.requestDownload('files/a');
  await web.pluginData.evict('files/a');
  expect(invoke.mock.calls.map(([, req]) => [req.operation, req.payload])).toEqual([
    ['pluginData.listRemote', { path: 'files', offset: 10 }],
    ['pluginData.requestDownload', { path: 'files/a' }],
    ['pluginData.evict', { path: 'files/a' }],
  ]);
});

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

it('binds embedded requests to the parent and preserves the plugin widget context', async () => {
  vi.resetModules();
  const postMessage = vi.fn();
  const parent = { postMessage };
  const addEventListener = vi.fn();
  const widget = {
    widgetId: 'total',
    pluginId: 'org.example.library',
    instanceId: 'a',
    settings: { limit: 3 },
  };
  const search =
    '?' + new URLSearchParams({ widget: JSON.stringify(widget), configureWidget: 'true' });
  vi.stubGlobal('window', {
    parent,
    addEventListener,
    setTimeout,
    clearTimeout,
    location: { search },
  });
  const { embedded, web } = await import('./index');
  expect(embedded.widget()).toEqual({ ...widget, configuring: true });
  const request = web.database.count({ table: 'loans' });
  const [{ id, command, args }] = postMessage.mock.calls[0];
  expect(command).toBe('plugin_invoke');
  expect(args.entrypoint).toBe('host.request');
  expect(args.payload.operation).toBe('database.count');
  expect(args.payload.pluginId).toBeUndefined();
  const receive = addEventListener.mock.calls[0][1];
  const value = {
    apiVersion: '1.x',
    requestId: args.payload.requestId,
    ok: true,
    data: { count: 4 },
  };
  const data = { type: 'islune-plugin-response', id, ok: true, value };
  receive({ source: {}, data: { ...data, ok: false } });
  receive({ source: parent, data });
  await expect(request).resolves.toBe(4);
  embedded.updateWidget({ limit: 7 });
  expect(postMessage).toHaveBeenLastCalledWith(
    { type: 'islune-plugin-widget-settings', settings: { limit: 7 } },
    '*',
  );
});

it('passes only operation and payload across the embedded service boundary', async () => {
  const send = vi.fn().mockResolvedValue('ok');
  const request = {
    pluginId: 'org.example.unrelated',
    operation: 'attachments.create',
    payload: { resourceId: 'item' },
  };
  await expect(createSurfaceClient(send).service(request)).resolves.toEqual('ok');
  expect(send).toHaveBeenCalledWith('service_request', {
    operation: request.operation,
    payload: request.payload,
  });
});

it('requests the public rate table through the existing service operation', async () => {
  const rates = { EUR: { rate: 0.9, date: '2026-09-02' } };
  const send = vi.fn().mockResolvedValue(rates);
  const table = await createSurfaceClient(send).exchangeRates.latest();
  expect(table.EUR).toEqual(rates.EUR);
  expect(table.JPY).toBeUndefined();
  expect(send).toHaveBeenCalledWith('service_request', {
    operation: 'exchangeRates.latest',
    payload: {},
  });
});
