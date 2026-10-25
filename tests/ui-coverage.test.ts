import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ui from '../packages/plugin-sdk/src/ui';
import { scanUI, verifyUIInventory } from '../scripts/audit-ui.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

describe('complete host UI coverage', () => {
  it('also exposes every declarative node as a directly reusable React component', async () => {
    const protocol = await readFile(resolve(root, 'packages/plugin-protocol/src/index.ts'), 'utf8');
    const types = protocol.match(/export type UiComponent =([\s\S]*?);/)![1];
    for (const [, component] of types.matchAll(/'([^']+)'/g))
      expect(ui, component).toHaveProperty(component);
  });
  it('reviews every host composition and shares every actual desktop stylesheet', async () => {
    const report = await verifyUIInventory(await scanUI());
    for (const module of report.shared) {
      for (const component of module.components)
        expect(ui, `${module.file}#${component}`).toHaveProperty(component);
      const source = await readFile(resolve(root, module.file), 'utf8');
      expect(source).not.toMatch(/(?:from|import\()\s*['"][^'"]*(?:apps\/desktop|@tauri-apps)/);
    }
    expect(report.styles.length).toBeGreaterThan(0);
  });

  it('exposes every reviewed UI dependency through a buildable SDK subpath', async () => {
    const inventory = JSON.parse(
      await readFile(resolve(root, 'docs/plugin-development/ui-inventory.json'), 'utf8'),
    );
    const sdk = JSON.parse(
      await readFile(resolve(root, 'packages/plugin-sdk/package.json'), 'utf8'),
    );
    for (const dependency of Object.values(inventory.dependencies) as {
      kind: string;
      entry?: string;
      styles?: string;
    }[]) {
      if (dependency.kind !== 'ui') continue;
      expect(Object.hasOwn(sdk.exports, dependency.entry!)).toBe(true);
      if (dependency.styles) expect(Object.hasOwn(sdk.exports, dependency.styles)).toBe(true);
    }
  });
});
