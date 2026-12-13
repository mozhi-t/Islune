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
  expect(registered).toContain('plugin_open');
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
