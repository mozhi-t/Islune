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

it('keeps host developer options out of plugin settings with overlapping namespaces', async () => {
  for (const dbNamespace of ['developer', 'developer_mode']) {
    const id = 'org.example.tools';
    const bridge = createSurfaceBridge(
      id,
      () => ({ id, name: 'Tools', version: '1.0.0', enabled: true, manifest: { dbNamespace } }),
      () => true,
      () => {},
    );
    for (const key of ['ui.developerMode', 'ui.developer.previewTransitions']) {
      await expect(bridge.invoke('setting_set', { key, value: true })).rejects.toThrow();
      await expect(bridge.invoke('setting_get', { key })).rejects.toThrow();
    }
    await bridge.invoke('setting_set', { key: `ui.${dbNamespace}.color`, value: 'blue' });
    bridge.dispose();
  }
  expect(call).toHaveBeenCalledTimes(2);
});

it('shares the fixed currency feed across publishers and checks current access before every read', async () => {
  const date = new Date().toISOString().slice(0, 10);
  const rows = ['CNY', 'EUR', 'GBP', 'HKD', 'JPY', 'KWD'].map((quote) => ({
    base: 'USD',
    quote,
    rate: 7,
    date,
  }));
  const request = vi.fn(async () => Response.json(rows));
  vi.stubGlobal('fetch', request);
  for (const id of ['org.example.budget', 'official.subscriptions', 'dev.local.currency']) {
    const plugin = { id, name: id, version: '1.0.0', enabled: true };
    const grants = new Set<string>();
    const bridge = createSurfaceBridge(
      id,
      () => (plugin.enabled ? plugin : undefined),
      (permission) => grants.has(permission),
      () => {},
    );
    const read = () =>
      bridge.invoke('service_request', {
        operation: 'exchangeRates.latest',
        pluginId: 'official.unrelated',
        payload: { url: 'https://example.org/', base: 'EUR' },
      });
    await expect(read()).rejects.toThrow('无权');
    grants.add('storage.own');
    await expect(read()).resolves.toMatchObject({ CNY: { date, rate: 7 } });
    grants.clear();
    await expect(read()).rejects.toThrow('无权');
    grants.add('storage.own');
    plugin.enabled = false;
    await expect(read()).rejects.toThrow('停用');
    bridge.dispose();
  }
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith(
    'https://api.frankfurter.dev/v2/rates?base=USD&quotes=CNY,EUR,GBP,HKD,JPY,KWD',
    expect.anything(),
  );
  expect(call).not.toHaveBeenCalled();
});

it('isolates mobile picker handles and scopes each grant to one successful selection', async () => {
  const id = 'org.example.reader';
  const dialogs = {
    open: vi.fn(async () => ['document:a/first.png', 'document:b/second.jpg']),
    save: vi.fn(),
    openUrl: vi.fn(),
  };
  const owner = () => ({ id, name: 'Reader', version: '1.0.0', enabled: true });
  const page = createSurfaceBridge(
    id,
    owner,
    () => true,
    () => {},
    dialogs,
  );
  const other = createSurfaceBridge(
    id,
    owner,
    () => true,
    () => {},
    dialogs,
  );
  await page.invoke('dialog_open', { multiple: true, filters: [{ extensions: ['png', 'jpg'] }] });
  expect(dialogs.open).toHaveBeenCalledWith(true, true);
  const command = 'attachment_import';
  const args = { path: 'document:a/first.png' };
  await expect(other.invoke(command, args)).rejects.toThrow();
  await page.invoke(command, args);
  await expect(page.invoke(command, args)).rejects.toThrow();
  await page.invoke(command, { path: 'document:b/second.jpg' });
  expect(call).toHaveBeenCalledTimes(2);
  page.dispose();
  other.dispose();
});

it('only requests a fixed public holiday file for a validated year', async () => {
  const id = 'org.example.calendar';
  const authorized = vi.fn(() => false);
  const bridge = createSurfaceBridge(
    id,
    () => ({ id, name: 'Calendar', version: '1', enabled: true }),
    authorized,
    () => {},
  );
  const request = (year: unknown) =>
    bridge.invoke('service_request', {
      operation: 'holidays.china',
      payload: { year, url: 'https://example.org', text: 'private' },
    });
  const fetch = vi.fn(async () => new Response(JSON.stringify({ year: 2027, days: [] })));
  vi.stubGlobal('fetch', fetch);
  await expect(request(2027)).rejects.toThrow();
  authorized.mockReturnValue(true);
  await expect(request('2027?data=x')).rejects.toThrow();
  await expect(request(2027)).resolves.toEqual({ year: 2027, days: [] });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/2027.json',
    expect.objectContaining({
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    }),
  );
  bridge.dispose();
});
