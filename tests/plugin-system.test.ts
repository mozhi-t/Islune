import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import { PLUGIN_SYSTEM } from '../packages/plugin-protocol/src/system';

it('keeps product IDs out of desktop, mobile and shared UI runtime paths', () => {
  const roots = [
    'apps/desktop/src',
    'apps/mobile/src',
    'packages/ui/src',
    'apps/desktop/src-tauri/src',
  ];
  const offenders: string[] = [];
  for (const root of roots) {
    for (const path of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (
        !/\.(tsx?|css|rs)$/.test(path) ||
        /(?:\.test\.tsx?|tests?\.rs|performance\.rs)$|[\\/]tests[\\/]/.test(path)
      )
        continue;
      const file = join(root, path);
      const source = readFileSync(file, 'utf8').replace(
        /#\[cfg\(test\)\]\s*mod \w*tests\s*\{[\s\S]*/,
        '',
      );
      if (/official\.[a-z][a-z0-9-]*/.test(source)) offenders.push(file);
    }
  }
  expect(offenders).toEqual([]);
});

it('keeps the system version separate from plugin releases', () => {
  expect(PLUGIN_SYSTEM).toEqual({ name: 'Islune Plugin System', version: '1.0' });
});
