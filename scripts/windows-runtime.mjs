import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cache = fileURLToPath(new URL('../.tools/windows-build/runtime/', import.meta.url));
const cryptoSuffixes = {
  'x86_64-pc-windows-msvc': '-x64',
  'aarch64-pc-windows-msvc': '-arm64',
  'i686-pc-windows-msvc': '',
};
// Match the normal libsqlite3-sys SQLCipher amalgamation build.
const sqliteDefines = [
  'SQLITE_CORE',
  'SQLITE_DEFAULT_FOREIGN_KEYS=1',
  'SQLITE_ENABLE_API_ARMOR',
  'SQLITE_ENABLE_COLUMN_METADATA',
  'SQLITE_ENABLE_DBSTAT_VTAB',
  'SQLITE_ENABLE_FTS3',
  'SQLITE_ENABLE_FTS3_PARENTHESIS',
  'SQLITE_ENABLE_FTS5',
  'SQLITE_ENABLE_JSON1',
  'SQLITE_ENABLE_LOAD_EXTENSION=1',
  'SQLITE_ENABLE_MEMORY_MANAGEMENT',
  'SQLITE_ENABLE_RTREE',
  'SQLITE_ENABLE_STAT4',
  'SQLITE_SOUNDEX',
  'SQLITE_THREADSAFE=1',
  'SQLITE_USE_URI',
  'HAVE_USLEEP=1',
  'HAVE_ISNAN',
  '_POSIX_THREAD_SAFE_FUNCTIONS',
  'SQLITE_HAS_CODEC',
  'SQLITE_TEMP_STORE=2',
  'SQLITE_EXTRA_INIT=sqlcipher_extra_init',
  'SQLITE_EXTRA_SHUTDOWN=sqlcipher_extra_shutdown',
  'HAVE_STDINT_H=1',
];

function run(program, args, cwd, env, capture = false) {
  const result = spawnSync(program, args, {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${program} exited with code ${result.status}`);
  return result.stdout;
}

function dependencies(binary, env) {
  const output = run('dumpbin.exe', ['/DEPENDENTS', binary], dirname(binary), env, true);
  return new Set(
    Array.from(output.matchAll(/^\s+([\w.-]+\.dll)\s*$/gim), ([, name]) => name.toLowerCase()),
  );
}

function linkOpenSsl({ desktop, env, target, explicitTarget, openssl, work, prefix }) {
  // The locked Cargo dependency ships a configured static OpenSSL build. Reuse its
  // objects so the DLL has the same crypto implementation as the bundled build.
  const vendorEnv = { ...env, LC_ALL: 'C' };
  delete vendorEnv.OPENSSL_NO_VENDOR;
  delete vendorEnv[`${target.toUpperCase().replaceAll('-', '_')}_OPENSSL_NO_VENDOR`];
  const build = run(
    'cargo',
    [
      'build',
      '-p',
      'openssl-sys',
      '--release',
      '--locked',
      '--message-format=json',
      ...(explicitTarget ? ['--target', explicitTarget] : []),
    ],
    desktop,
    vendorEnv,
    true,
  );
  const artifact = build
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
    .find(
      (message) =>
        message.reason === 'build-script-executed' && message.package_id.includes('#openssl-sys@'),
    );
  const vendor = artifact && join(artifact.out_dir, 'openssl-build', 'install');
  const archive = vendor && join(vendor, 'lib', 'libcrypto.lib');
  if (!archive || !existsSync(archive)) throw new Error('无法定位 Cargo 构建的 OpenSSL 静态库');

  // Only export upstream API symbols that are present in this platform's build.
  const members = run('dumpbin.exe', ['/LINKERMEMBER:1', archive], work, env, true);
  const symbols = new Set(
    Array.from(members.matchAll(/^\s+[\da-f]+\s+([\w]+)\s*$/gim), ([, name]) => name),
  );
  const cryptoVersion = readFileSync(join(openssl, 'VERSION.dat'), 'utf8').match(
    /^MAJOR=(\d+)$/m,
  )?.[1];
  if (!cryptoVersion) throw new Error('无法读取 OpenSSL 主版本');
  const name = `libcrypto-${cryptoVersion}${cryptoSuffixes[target]}.dll`;
  const definitions = readFileSync(join(openssl, 'util', 'libcrypto.num'), 'utf8');
  const decoration = target.startsWith('i686-') ? '_' : '';
  const exports = Array.from(
    definitions.matchAll(/^(\w+)\s+(\d+)\s+\S+\s+EXIST:[^:]*:(FUNCTION|VARIABLE):/gm),
  )
    .filter(([, symbol]) => symbols.has(`${decoration}${symbol}`))
    .map(
      ([, symbol, ordinal, kind]) => `  ${symbol} @${ordinal}${kind === 'VARIABLE' ? ' DATA' : ''}`,
    );
  if (!exports.length) throw new Error('无法定位 OpenSSL DLL 导出函数');
  const definition = join(work, 'libcrypto.def');
  writeFileSync(definition, `LIBRARY ${name}\nEXPORTS\n${exports.join('\n')}\n`);

  const anchor = join(work, 'crypto.c');
  writeFileSync(anchor, 'int islune_crypto_anchor;\n');
  mkdirSync(join(prefix, 'bin'), { recursive: true });
  mkdirSync(join(prefix, 'lib'));
  cpSync(join(vendor, 'include'), join(prefix, 'include'), { recursive: true });
  run(
    'cl.exe',
    [
      '/nologo',
      '/MT',
      '/LD',
      anchor,
      `/Fe:${join(prefix, 'bin', name)}`,
      '/link',
      `/DEF:${definition}`,
      `/IMPLIB:${join(prefix, 'lib', 'libcrypto.lib')}`,
      archive,
      'ws2_32.lib',
      'gdi32.lib',
      'advapi32.lib',
      'crypt32.lib',
      'user32.lib',
    ],
    work,
    env,
  );
}

export function windowsDatabaseVariables(target, root, sqlcipher) {
  // openssl-sys understands target-prefixed settings. Global OPENSSL_* paths
  // would also invalidate aws-lc-sys, Rustls and S3 when switching builds.
  const prefix = target.toUpperCase().replaceAll('-', '_');
  return {
    [`${prefix}_OPENSSL_NO_VENDOR`]: '1',
    [`${prefix}_OPENSSL_INCLUDE_DIR`]: join(root, 'openssl', 'include'),
    [`${prefix}_OPENSSL_LIB_DIR`]: join(root, 'openssl', 'lib'),
    [`${prefix}_OPENSSL_LIBS`]: 'libcrypto',
    [`${prefix}_OPENSSL_STATIC`]: '0',
    LIBSQLITE3_SYS_USE_PKG_CONFIG: '1',
    SQLCIPHER_LIB_DIR: root,
    SQLCIPHER_INCLUDE_DIR: sqlcipher,
    SQLCIPHER_STATIC: '0',
  };
}

export function prepareWindowsDatabase({ desktop, env, output, createsBundle }) {
  // Local debug builds share target/debug with dev and Rust tests.
  if (output.debug && !createsBundle) return env;

  const target =
    output.target ?? run('rustc', ['-vV'], desktop, env, true).match(/^host: (\S+)/m)?.[1];
  if (!Object.hasOwn(cryptoSuffixes, target))
    throw new Error(`Unsupported Windows DLL target: ${target}`);
  const metadata = JSON.parse(
    run(
      'cargo',
      ['metadata', '--locked', '--format-version', '1', '--filter-platform', target],
      desktop,
      env,
      true,
    ),
  );
  const source = (name) => {
    const packages = metadata.packages.filter((entry) => entry.name === name);
    if (packages.length !== 1) throw new Error(`Could not identify the locked ${name} source`);
    return dirname(packages[0].manifest_path);
  };
  const openssl = join(source('openssl-src'), 'openssl');
  const sqlcipher = join(source('libsqlite3-sys'), 'sqlcipher');
  const extraFlags = (env.LIBSQLITE3_FLAGS ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((flag) => {
      if (flag.startsWith('-D') || flag.startsWith('-U')) return `/${flag.slice(1)}`;
      if (flag.startsWith('SQLITE_')) return `/D${flag}`;
      throw new Error(`Invalid LIBSQLITE3_FLAGS value: ${flag}`);
    });
  for (const name of ['SQLITE_MAX_VARIABLE_NUMBER', 'SQLITE_MAX_EXPR_DEPTH', 'SQLITE_MAX_COLUMN']) {
    if (env[name]) extraFlags.unshift(`/D${name}=${env[name]}`);
  }
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        target,
        openssl,
        sqlcipher,
        env.VCTOOLSVERSION,
        sqliteDefines,
        extraFlags,
        'vendor-exports-v1',
      ]),
    )
    .digest('hex')
    .slice(0, 16);
  const root = join(cache, `${target}-${key}`);
  if (!existsSync(join(root, 'sqlcipher.dll'))) {
    mkdirSync(cache, { recursive: true });
    const work = mkdtempSync(join(cache, 'build-'));
    try {
      const staging = join(work, 'runtime');
      const prefix = join(staging, 'openssl');
      mkdirSync(staging);
      console.log(`Building Windows runtime DLLs for ${target}`);
      linkOpenSsl({ desktop, env, target, explicitTarget: output.target, openssl, work, prefix });
      run(
        'cl.exe',
        [
          '/nologo',
          '/O2',
          '/MT',
          '/LD',
          '/w',
          '/DSQLITE_API=__declspec(dllexport)',
          ...sqliteDefines.map((flag) => `/D${flag}`),
          ...extraFlags,
          `/I${join(prefix, 'include')}`,
          join(sqlcipher, 'sqlite3.c'),
          `/Fe:${join(staging, 'sqlcipher.dll')}`,
          '/link',
          `/IMPLIB:${join(staging, 'sqlcipher.lib')}`,
          join(prefix, 'lib', 'libcrypto.lib'),
        ],
        work,
        env,
      );
      try {
        renameSync(staging, root);
      } catch (error) {
        if (!existsSync(join(root, 'sqlcipher.dll'))) throw error;
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  const cryptoName = cryptoDependency(join(root, 'sqlcipher.dll'), env);
  mkdirSync(output.directory, { recursive: true });
  for (const [sourcePath, name] of [
    [join(root, 'sqlcipher.dll'), 'sqlcipher.dll'],
    [join(root, 'openssl', 'bin', cryptoName), cryptoName],
  ]) {
    const destination = join(output.directory, name);
    if (!existsSync(destination) || !readFileSync(sourcePath).equals(readFileSync(destination))) {
      copyFileSync(sourcePath, destination);
    }
  }
  return { ...env, ...windowsDatabaseVariables(target, root, sqlcipher) };
}

function cryptoDependency(sqlcipher, env) {
  const crypto = [...dependencies(sqlcipher, env)].find((name) =>
    /^libcrypto-[\w.-]+\.dll$/.test(name),
  );
  if (!crypto) throw new Error('SQLCipher is missing its OpenSSL DLL dependency.');
  return crypto;
}

export function windowsRuntimeResources(output, env) {
  const sqlcipher = join(output.directory, 'sqlcipher.dll');
  const core = join(output.directory, 'deps', 'islune_core.dll');
  const launcher = join(output.directory, 'islune.exe');
  if (
    !existsSync(sqlcipher) ||
    !existsSync(core) ||
    !existsSync(launcher) ||
    !readFileSync(launcher).includes('islune_desktop_run\0') ||
    !dependencies(core, env).has('sqlcipher.dll') ||
    dependencies(launcher, env).has('sqlcipher.dll')
  ) {
    throw new Error('缺少分离的 Windows 程序库。请先运行 pnpm build:desktop。');
  }
  const files = {
    [core]: 'islune_core.dll',
    [sqlcipher]: 'sqlcipher.dll',
  };
  const crypto = cryptoDependency(sqlcipher, env);
  files[join(output.directory, crypto)] = crypto;
  for (const path of Object.keys(files)) {
    if (!existsSync(path)) throw new Error(`缺少 Windows 程序库 ${path}`);
  }
  return files;
}
