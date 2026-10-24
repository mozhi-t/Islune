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
  expect(
    registered.filter((name) => !main.permissions.includes(`allow-${name.replaceAll('_', '-')}`)),
  ).toEqual([]);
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
    ]).toContain(permission);
  expect(capability.permissions).not.toContain('core:default');
});
