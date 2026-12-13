import { describe, expect, it } from 'vitest';
import { assertExportContract } from './export-contract.mjs';

describe('Extism JS export contract', () => {
  it('rejects the missing middle export that shifts the real WASM dispatch table', () => {
    expect(() =>
      assertExportContract(
        ['activate', 'render', 'render_settings', 'start'],
        `declare module 'main' { export function activate(): I32; export function render(): I32; export function start(): I32; }`,
        {},
      ),
    ).toThrow('Missing in src/plugin.d.ts: render_settings');
  });
  it('requires exact source and interface names, while ignoring host imports and comments', () => {
    const declaration = `// export function fake(): I32;
      declare module "main" { export function start(): I32; /* export function hidden(): I32; */ export function render(): I32; }
      declare module "extism:host" { interface user { islune_request(ptr: I64): I64; } }`;
    expect(() =>
      assertExportContract(['render', 'start'], declaration, {
        contributes: { widgets: [{ entrypoint: 'render' }] },
      }),
    ).not.toThrow();
    expect(() => assertExportContract(['render'], declaration, {})).toThrow(
      'Missing in src/index.ts: start',
    );
  });
  it('rejects manifest entrypoints that were never declared or exported', () => {
    expect(() =>
      assertExportContract(['render'], `declare module 'main' { export function render(): I32; }`, {
        contributes: { search: [{ entrypoint: 'missing_search' }] },
      }),
    ).toThrow('Manifest entrypoint is not exported');
  });
});
