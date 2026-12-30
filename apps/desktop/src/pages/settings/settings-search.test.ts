import { describe, expect, it } from 'vitest';
import { findSettings } from './settings-search';

describe('root key settings search', () => {
  it.each([
    ['根秘钥', 'setting-export-recovery-key', '根秘钥'],
    ['恢复密钥', 'setting-export-recovery-key', '根秘钥'],
    ['查看密钥', 'setting-export-recovery-key', '根秘钥'],
    ['保护口令', 'setting-protection-passphrase', '保护口令'],
    ['修改口令', 'setting-protection-passphrase', '保护口令'],
    ['删除保护口令', 'setting-protection-passphrase', '保护口令'],
    ['恢复口令', 'setting-protection-passphrase', '保护口令'],
    ['导入根秘钥', 'setting-import-recovery-key', '导入根秘钥'],
    ['云端保存秘钥', 'setting-cloud-key-backup', '云端秘钥备份'],
    ['云端密钥备份', 'setting-cloud-key-backup', '云端秘钥备份'],
    ['Secret Key', 'setting-storage-source', '存储源设置'],
  ])('finds %s under the current name', (query, id, title) => {
    const section = ['setting-cloud-key-backup', 'setting-storage-source'].includes(id)
      ? 'sync'
      : 'privacy';
    expect(findSettings(query, true)[0]).toMatchObject({ section, id, title });
  });
});

it.each(['快速配置同步', '换机', '二维码', '同步链接'])(
  'finds sync cloning through %s',
  (query) => {
    expect(findSettings(query, false)[0]).toMatchObject({
      section: 'sync',
      id: 'setting-sync-clone',
      title: '克隆同步配置',
    });
  },
);

it('finds the clone rehearsal in developer settings', () => {
  expect(findSettings('预演克隆', false)[0]).toMatchObject({
    section: 'about',
    subpage: 'developer',
    id: 'setting-preview-sync-clone',
  });
});
