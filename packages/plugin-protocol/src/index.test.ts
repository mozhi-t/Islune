import { describe, expect, it } from 'vitest';
import { ManifestSchema, SearchProviderHitSchema } from './index';
const manifest = {
  id: 'com.example.test',
  name: 'Test',
  version: '1.0.0',
  apiVersion: '1.x',
  dbNamespace: 'test',
  entrypoints: { wasm: 'engine.wasm' },
  permissions: ['storage.own'],
  contributes: {
    widgets: [{ id: 'test', name: 'Test', entrypoint: 'render', defaultSize: { w: 4, h: 3 } }],
  },
};
describe('plugin manifest', () => {
  it('accepts the versioned contract and adds empty extension groups', () => {
    expect(ManifestSchema.parse(manifest).contributes.commands).toEqual([]);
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
