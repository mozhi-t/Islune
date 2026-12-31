import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
const read = (path: string) =>
  readFileSync(new URL(`../apps/desktop/src-tauri/${path}`, import.meta.url), 'utf8');
it('gates every application IPC command through the Tauri ACL', () => {
  const block = read('src/lib.rs').match(/generate_handler!\[([\s\S]*?)\]/)?.[1];
  expect(block).toBeTruthy();
  const registered = block!
    .split(',')
    .map((value) => value.trim().split('::').at(-1))
    .filter((value): value is string => !!value);
  const acl = read('build.rs').match(/\.commands\(&\[([\s\S]*?)\]/)?.[1] || '';
  const explicit = new Set([...acl.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]));
  expect(registered.filter((name) => !explicit.has(name))).toEqual([]);
  const main = JSON.parse(read('capabilities/main.json')) as {
    windows: string[];
    permissions: string[];
  };
  expect(main.windows).toEqual(['main']);
  expect(main.permissions).not.toContain('*');
  const lockedOnly = ['vault_status', 'vault_retry', 'vault_initialize', 'vault_recover'];
  const permission = (command: string) => `allow-${command.replaceAll('_', '-')}`;
  const locked = JSON.parse(read('capabilities/vault-locked.json'));
  expect(locked.windows).toEqual(['vault-locked']);
  const receive = ['sync_clone_link', 'sync_clone_receive'];
  expect(locked.permissions).toEqual(
    [...lockedOnly, ...receive, 'application_exit'].map(permission),
  );
  expect(locked.permissions).not.toContain('allow-sync-clone-share');
  for (const name of ['capture', 'marketplace', 'notification-popup', 'storage-maintenance']) {
    const permissions = JSON.parse(read('capabilities/' + name + '.json')).permissions as string[];
    expect(permissions.filter((p) => p.startsWith('allow-sync-clone-'))).toEqual([]);
    expect(permissions.filter((p) => p.startsWith('allow-onboarding-'))).toEqual([]);
  }
  expect(JSON.parse(read('tauri.conf.json')).plugins['deep-link'].desktop.schemes).toEqual([
    'islune',
  ]);
  const marketplaceOnly = [
    'plugin_catalog_restore',
    'plugin_catalog_browse',
    'plugin_catalog_inspect',
    'plugin_catalog_install',
    'plugin_market_catalog',
  ];
  const marketplace = JSON.parse(read('capabilities/marketplace.json'));
  expect(marketplaceOnly.every((name) => marketplace.permissions.includes(permission(name)))).toBe(
    true,
  );
  const popupOnly = ['notification_popup_snapshot', 'notification_popup_action'];
  const popup = JSON.parse(read('capabilities/notification-popup.json'));
  expect(popup.windows).toEqual(['notification-popup']);
  expect(popup.permissions.filter((name: string) => name.startsWith('allow-')).sort()).toEqual(
    popupOnly.map(permission).sort(),
  );
  expect(registered.filter((name) => !main.permissions.includes(permission(name))).sort()).toEqual(
    [...lockedOnly, ...marketplaceOnly, ...popupOnly].sort(),
  );
  const maintenance = JSON.parse(read('capabilities/storage-maintenance.json'));
  expect(maintenance.windows).toEqual(['storage-maintenance']);
  const worker = read('src/storage_maintenance/mod.rs').match(
    /generate_handler!\[([\s\S]*?)\]/,
  )?.[1];
  expect(worker).toBeTruthy();
  const workerCommands = worker!
    .split(',')
    .map((command) => command.trim())
    .filter(Boolean);
  expect(workerCommands.every((command) => explicit.has(command))).toBe(true);
  expect(
    maintenance.permissions.filter((name: string) => name.startsWith('allow-')).sort(),
  ).toEqual(workerCommands.map(permission).sort());
  expect(maintenance.permissions).not.toContain('core:default');
  expect(workerCommands.some((command) => registered.includes(command))).toBe(false);
});
it('limits the floating capture window to its actual needs', () => {
  const capability = JSON.parse(read('capabilities/capture.json')) as {
    windows: string[];
    permissions: string[];
  };
  expect(capability.windows).toEqual(['capture']);
  for (const permission of capability.permissions)
    expect([
      'core:event:allow-listen',
      'core:event:allow-unlisten',
      'core:window:allow-hide',
      'allow-capture-create',
      'allow-capture-targets',
      'allow-privacy-password-activity',
    ]).toContain(permission);
  expect(capability.permissions).not.toContain('core:default');
});
