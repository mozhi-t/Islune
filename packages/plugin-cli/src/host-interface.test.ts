import { expect, it } from 'vitest';
import { assertHostImport, hostInterface } from './host-interface.mjs';

it('supplies the SDK host import even when the plugin only declares its exports', () => {
  const main = 'declare module "main" { export function load(): void; }';
  const full = hostInterface(main + '\n// declare module "extism:host"');
  expect(full).toContain(main);
  expect(full).toContain('islune_request(ptr: I64): I64');
  expect(hostInterface(full)).toBe(full);
  expect(hostInterface('declare type I64 = bigint;\n' + main).match(/type I64/g)).toHaveLength(1);
});

it('rejects a compiled SDK module without the actual host import', () => {
  expect(() => assertHostImport(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0))).toThrow(
    'islune_request',
  );
});
