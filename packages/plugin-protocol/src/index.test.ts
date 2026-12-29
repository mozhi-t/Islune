import { describe, expect, it } from 'vitest';
import {
  parsePluginSettings,
  ManifestSchema,
  WidgetsFileSchema,
  SearchProviderHitSchema,
} from './index';
const manifest = {
  id: 'com.example.test',
  name: 'Test',
  version: '1.0.0',
  apiVersion: '1.x',
  systemVersion: '1.0',
  dbNamespace: 'test',
  entrypoints: { wasm: 'engine.wasm' },
  permissions: ['storage.own'],
  contributes: {
    widgets: [{ id: 'test', name: 'Test', entrypoint: 'render', defaultSize: { w: 4, h: 3 } }],
  },
};
describe('plugin manifest', () => {
  it('distinguishes folder-only, full download and an absent preset', () => {
    expect(ManifestSchema.parse(manifest).pluginData).toBeUndefined();
    for (const downloadAll of [true, false]) {
      expect(ManifestSchema.parse({ ...manifest, pluginData: { downloadAll } }).pluginData).toEqual(
        { downloadAll },
      );
    }
    for (const pluginData of [{ downloadAll: 'false' }, { approved: true }, { path: '../other' }]) {
      expect(ManifestSchema.safeParse({ ...manifest, pluginData }).success).toBe(false);
    }
  });
  it('requires a supported system version and HTML entry for an embedded surface', () => {
    const entrypoints = { ...manifest.entrypoints, surface: 'embedded', ui: 'ui/index.html' };
    const accepts = (systemVersion?: string, ui = entrypoints.ui) =>
      ManifestSchema.safeParse({ ...manifest, systemVersion, entrypoints: { ...entrypoints, ui } })
        .success;
    expect(accepts()).toBe(false);
    expect(accepts('1.0')).toBe(true);
    expect(accepts('2.0')).toBe(false);
    expect(accepts('1.0', 'ui/main.js')).toBe(false);
  });
  it('accepts the versioned contract and adds empty extension groups', () => {
    expect(ManifestSchema.safeParse({ ...manifest, systemVersion: undefined }).success).toBe(false);
    expect(ManifestSchema.safeParse({ ...manifest, settingsOptions: [] }).success).toBe(false);
    expect(ManifestSchema.parse(manifest).contributes.commands).toEqual([]);
  });
  it('requires explicit append permission and a field list together', () => {
    const resource = { id: 'feed', name: 'Feed', table: 'items', type: 'feed' };
    const accepts = (actions: string[], appendFields?: string[]) =>
      ManifestSchema.safeParse({
        ...manifest,
        contributes: { resources: [{ ...resource, actions, appendFields }] },
      }).success;
    expect(accepts(['append'], ['entries'])).toBe(true);
    expect(accepts(['append'])).toBe(false);
    expect(accepts(['create'], ['entries'])).toBe(false);
    expect(accepts(['append'], ['entries.value'])).toBe(false);
  });
  it('rejects raw IPC permissions and escapes', () => {
    expect(ManifestSchema.safeParse({ ...manifest, permissions: ['tauri.sql'] }).success).toBe(
      false,
    );
    expect(
      ManifestSchema.safeParse({ ...manifest, entrypoints: { wasm: '../engine.wasm' } }).success,
    ).toBe(false);
    expect(ManifestSchema.safeParse({ ...manifest, official: true }).success).toBe(false);
  });
  it('rejects repeated extension IDs and duplicate grants', () => {
    expect(
      ManifestSchema.safeParse({ ...manifest, permissions: ['storage.own', 'storage.own'] })
        .success,
    ).toBe(false);
    expect(
      ManifestSchema.safeParse({
        ...manifest,
        contributes: {
          ...manifest.contributes,
          commands: [{ id: 'test', name: 'Run', entrypoint: 'run' }],
        },
      }).success,
    ).toBe(false);
  });
});

describe('search provider contract', () => {
  const hit = {
    id: 'session-id',
    title: '专注 25 分钟',
    pageId: 'history',
    payload: { resourceId: 'session-id' },
  };
  it('accepts data targeting a declared page ID shape', () => {
    expect(SearchProviderHitSchema.parse(hit)).toEqual(hit);
  });
  it('rejects caller-selected identities, external routes, and malformed labels', () => {
    expect(SearchProviderHitSchema.safeParse({ ...hit, pluginId: 'official.notes' }).success).toBe(
      false,
    );
    expect(
      SearchProviderHitSchema.safeParse({ ...hit, pageId: 'https://example.com' }).success,
    ).toBe(false);
    expect(SearchProviderHitSchema.safeParse({ ...hit, title: 'a'.repeat(201) }).success).toBe(
      false,
    );
  });
});

describe('widgets.json', () => {
  const widget = manifest.contributes.widgets[0];
  const parse = (extra: Record<string, unknown>) =>
    WidgetsFileSchema.safeParse({ schemaVersion: 1, widgets: [{ ...widget, ...extra }] }).success;
  it('accepts a static preview and validates size constraints', () => {
    expect(parse({ group: '今日', preview: { rows: ['写作'], progress: 40 } })).toBe(true);
    expect(parse({ minSize: { w: 5, h: 2 } })).toBe(false);
    expect(parse({ maxSize: { w: 2, h: 2 } })).toBe(false);
    expect(parse({ preview: { progress: 101 } })).toBe(false);
    expect(parse({ preview: { html: '<script/>' } })).toBe(false);
  });
});

it('only accepts settings actions exported by the package', () => {
  const option = { key: 'refresh', type: 'action', label: 'Refresh', action: 'invoke.refresh' };
  const settings = { schemaVersion: 1, groups: [{ id: 'data', title: 'Data', options: [option] }] };
  expect(() => parsePluginSettings(settings)).toThrow();
  expect(parsePluginSettings(settings, ['refresh'])).toEqual(settings);
  option.action = 'manageSnapshots';
  expect(() => parsePluginSettings(settings, ['refresh'])).toThrow();
});

it('limits reset actions to declared settings under the exact prefix', () => {
  const reset = { key: 'tool.reset', label: 'Reset', type: 'action', action: 'reset.tools' };
  const value = { key: 'tools.visible', label: 'Show tools', type: 'boolean', default: true };
  const settings = {
    schemaVersion: 1,
    groups: [{ id: 'tools', title: 'Tools', options: [reset, value] }],
  };
  expect(parsePluginSettings(settings)).toEqual(settings);
  reset.action = 'reset.tool';
  expect(() => parsePluginSettings(settings)).toThrow();
});
