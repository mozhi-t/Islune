import { join } from 'node:path';
import { expect, it } from 'vitest';
import { prepareWindowsDatabase, windowsDatabaseVariables } from '../scripts/windows-runtime.mjs';

it('keeps the dev and Rust test environment for unbundled Windows debug builds', () => {
  const env = Object.freeze({ OPENSSL_SRC_PERL: 'perl.exe' });
  const runtime = prepareWindowsDatabase({
    env,
    output: { debug: true, target: 'x86_64-pc-windows-msvc' },
    createsBundle: false,
  });
  expect(runtime).toEqual(env);
});

it('scopes the DLL paths to openssl-sys without changing the AWS TLS build inputs', () => {
  const env = windowsDatabaseVariables('aarch64-pc-windows-msvc', 'runtime', 'headers');
  expect(Object.keys(env).filter((key) => key.startsWith('OPENSSL_'))).toEqual([]);
  expect(env).toMatchObject({
    AARCH64_PC_WINDOWS_MSVC_OPENSSL_LIB_DIR: join('runtime', 'openssl', 'lib'),
    AARCH64_PC_WINDOWS_MSVC_OPENSSL_INCLUDE_DIR: join('runtime', 'openssl', 'include'),
    AARCH64_PC_WINDOWS_MSVC_OPENSSL_NO_VENDOR: '1',
    AARCH64_PC_WINDOWS_MSVC_OPENSSL_STATIC: '0',
    SQLCIPHER_LIB_DIR: 'runtime',
    SQLCIPHER_STATIC: '0',
  });
});
