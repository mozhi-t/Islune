import { describe, expect, it } from 'vitest';
import { findSettings } from './settings-search';
import {
  defaultConnection,
  r2AccountId,
  r2Endpoint,
  storageLocation,
  storageProviderFor,
  storageProviders,
} from './storage-providers';

describe('desktop storage providers', () => {
  it('puts Bitiful first and makes every provider searchable by name', () => {
    expect(storageProviders[0].id).toBe('bitiful');
    expect(new Set(storageProviders.map(({ id }) => id)).size).toBe(storageProviders.length);
    for (const provider of storageProviders) {
      expect(findSettings(provider.name, true)[0]?.id).toBe('setting-storage-source');
    }
  });

  it.each([
    ['bitiful', 'cn-east-1', 'https://s3.bitiful.net'],
    ['qiniu', 'cn-north-1', 'https://s3.cn-north-1.qiniucs.com'],
    ['aliyun', 'cn-hangzhou', 'https://s3.oss-cn-hangzhou.aliyuncs.com'],
    ['tencent', 'ap-guangzhou', 'https://cos.ap-guangzhou.myqcloud.com'],
    ['volcengine', 'cn-shanghai', 'https://tos-s3-cn-shanghai.volces.com'],
    ['baidu', 'bj', 'https://s3.bj.bcebos.com'],
    ['aws', 'cn-northwest-1', ''],
    ['b2', 'us-west-004', 'https://s3.us-west-004.backblazeb2.com'],
    ['wasabi', 'ap-northeast-1', 'https://s3.ap-northeast-1.wasabisys.com'],
    ['digitalocean', 'sgp1', 'https://sgp1.digitaloceanspaces.com'],
  ])('uses the S3 endpoint and signing region for %s', (id, code, endpoint) => {
    const provider = storageProviders.find((item) => item.id === id)!;
    expect(provider.locations?.find((item) => item.code === code)?.connection).toEqual({
      endpoint,
      region: id === 'digitalocean' ? 'us-east-1' : code,
      pathStyle: false,
    });
  });

  it('recognizes every preset by its saved connection, including locations with a shared signing region', () => {
    for (const provider of storageProviders) {
      if (!provider.locations) continue;
      expect(defaultConnection(provider)).toEqual(provider.locations[0].connection);
      for (const location of provider.locations) {
        const { connection } = location;
        if (provider.id !== 'aws') expect(new URL(connection.endpoint).protocol).toBe('https:');
        expect(storageProviderFor(connection)).toBe(provider);
        expect(storageLocation(provider, connection)).toBe(location);
      }
    }
  });

  it('leaves unmatched endpoints, region overrides and path-style overrides editable', () => {
    const bitiful = defaultConnection(storageProviders[0]);
    for (const override of [
      { endpoint: 'https://s3.bitiful.net.example.org' },
      { endpoint: 'http://127.0.0.1:9000' },
      { region: 'us-east-1' },
      { pathStyle: true },
    ]) {
      expect(storageProviderFor({ ...bitiful, ...override }).id).toBe('custom');
    }
  });

  it('only accepts complete R2 account IDs and exact public endpoints', () => {
    const id = '0123456789abcdef0123456789abcdef';
    const endpoint = `https://${id}.r2.cloudflarestorage.com`;
    expect(r2Endpoint(` ${id.toUpperCase()} `)).toBe(endpoint);
    expect(r2AccountId(endpoint)).toBe(id);
    expect(r2Endpoint('')).toBe('');
    expect(r2Endpoint(`${id}.example.org`)).toBe('');
    expect(r2AccountId(`${endpoint}.example.org`)).toBe('');
    expect(storageProviderFor({ region: 'auto', pathStyle: true, endpoint }).id).toBe('r2');
    expect(storageProviderFor({ region: 'auto', pathStyle: false, endpoint }).id).toBe('custom');
  });
});
