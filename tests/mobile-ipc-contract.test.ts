import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (name: string) =>
  readFileSync(new URL(`../apps/mobile/src-tauri/${name}`, import.meta.url), 'utf8');

it('grants each Android IPC command only to the main WebView', () => {
  const block = read('src/android.rs').match(/generate_handler!\[([\s\S]*?)\]/)?.[1];
  const registered = (block ?? '')
    .split(',')
    .map((entry) => entry.trim().split('::').at(-1))
    .filter(Boolean);
  expect(registered).toEqual(
    expect.arrayContaining([
      'plugin_open',
      'mobile_app_info',
      'developer_avatar',
      'mobile_application_settings',
      'mobile_update_check',
      'mobile_update_download',
      'mobile_update_cancel',
      'mobile_update_export',
      'onboarding_inspect_plugin',
      'onboarding_install_plugin',
      'plugin_catalog_restore',
      'plugin_cached_list',
      'capture_targets',
      'capture_create',
      'catalog_plugin_updates_check',
      'catalog_plugin_update_start',
      'catalog_plugin_update_status',
      'catalog_plugin_update_clear',
      'catalog_plugin_update_restart',
    ]),
  );
  expect(registered).not.toContain('application_capture_open');
  expect(registered).not.toContain('storage_begin');
  const declared = [...read('build.rs').matchAll(/"([a-z_]+)"/g)]
    .map((match) => match[1])
    .filter((name) => name !== 'android');
  const capability = JSON.parse(read('capabilities/main.json'));
  expect(declared.toSorted()).toEqual(registered.toSorted());
  expect(capability.windows).toEqual(['main']);
  expect(capability.remote).toBeUndefined();
  expect(capability.permissions.toSorted()).toEqual(
    [
      'core:event:allow-listen',
      'core:event:allow-unlisten',
      ...declared.map((name) => `allow-${name.replaceAll('_', '-')}`),
    ].toSorted(),
  );
});
