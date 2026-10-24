#!/usr/bin/env node
import { readFile, writeFile, mkdir, readdir, stat, watch, lstat } from 'node:fs/promises';
import { resolve, relative, dirname, join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, sign, createPrivateKey } from 'node:crypto';
import { spawn } from 'node:child_process';
import { build as esbuild, transform } from 'esbuild';
import { assertExportContract } from './export-contract.mjs';
import { zipSync, strToU8 } from 'fflate';
import { ManifestSchema } from '@workspace/plugin-protocol';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const args = process.argv.slice(2);
const command = args.shift() ?? 'help';
const positional = args.filter(
  (arg, i) => !arg.startsWith('--') && (i === 0 || !args[i - 1].startsWith('--')),
);
const option = (name) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const invocationRoot =
  process.cwd() === resolve(packageRoot, 'packages/plugin-cli')
    ? (process.env.INIT_CWD ?? packageRoot)
    : process.cwd();
const directory = resolve(invocationRoot, option('dir') ?? positional[0] ?? '.');
const json = async (path) => JSON.parse(await readFile(path, 'utf8'));
const safePath = (path) =>
  !path.includes('\\') &&
  !path.includes(':') &&
  path.split('/').every((part) => part && part !== '.' && part !== '..');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function manifestAt(dir) {
  const manifest = ManifestSchema.parse(await json(join(dir, 'manifest.json')));
  if (manifest.id.startsWith('app.islune.') || manifest.dbNamespace.startsWith('core'))
    throw new Error('The official namespace is reserved.');
  return manifest;
}

function exec(file, childArgs, cwd) {
  return new Promise((yes, no) => {
    const child = spawn(file, childArgs, {
      cwd,
      stdio: 'inherit',
      windowsHide: true,
      env: {
        ...process.env,
        PATH: [
          resolve(packageRoot, '.tools/binaryen-version_133/bin'),
          resolve(packageRoot, '.tools'),
          process.env.PATH,
        ].join(delimiter),
      },
    });
    child.once('error', no);
    child.once('exit', (code) =>
      code === 0 ? yes() : no(new Error(`${file} exited with ${code}`)),
    );
  });
}

async function validate(dir, requireWasm = true) {
  const manifest = await manifestAt(dir);
  if (requireWasm) {
    const wasm = await readFile(join(dir, manifest.entrypoints.wasm));
    if (!wasm.subarray(0, 8).equals(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])))
      throw new Error('The logic entrypoint is not WebAssembly. Run build first.');
  }
  if (manifest.entrypoints.ui) await stat(join(dir, manifest.entrypoints.ui));
  const schemaPath = join(dir, 'database/schema.json');
  const schema = await json(schemaPath).catch((error) => {
    if (error.code === 'ENOENT') return { schemaVersion: 1, tables: [] };
    throw error;
  });
  if (
    !Number.isSafeInteger(schema.schemaVersion) ||
    schema.schemaVersion < 1 ||
    !Array.isArray(schema.tables)
  )
    throw new Error('Invalid database schema.');
  for (const table of schema.tables) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(table.name) || !Array.isArray(table.columns))
      throw new Error('Invalid table declaration.');
    for (const column of table.columns)
      if (
        !/^[a-z][a-z0-9_]{0,62}$/.test(column.name) ||
        !['TEXT', 'INTEGER', 'REAL', 'JSON'].includes(column.type)
      )
        throw new Error('Invalid column declaration.');
  }
  return manifest;
}

async function compile(dir) {
  const manifest = await validate(dir, false);
  await mkdir(join(dir, '.build'), { recursive: true });
  await mkdir(dirname(join(dir, manifest.entrypoints.wasm)), { recursive: true });
  // ESM metadata exposes entrypoint exports without executing untrusted JS.
  // CJS metadata reports no names, so validate first and then transform to CJS.
  const bundle = await esbuild({
    entryPoints: [join(dir, 'src/index.ts')],
    outfile: join(dir, '.build/plugin.cjs'),
    alias: { '@workspace/plugin-sdk': resolve(packageRoot, 'packages/plugin-sdk/src/index.ts') },
    bundle: true,
    platform: 'neutral',
    format: 'esm',
    target: 'es2020',
    logLevel: 'info',
    metafile: true,
    write: false,
  });
  const exported = Object.values(bundle.metafile.outputs).flatMap((output) => output.exports);
  assertExportContract(exported, await readFile(join(dir, 'src/plugin.d.ts'), 'utf8'), manifest);
  const compiled = await transform(bundle.outputFiles[0].text, {
    format: 'cjs',
    target: 'es2020',
    platform: 'neutral',
  });
  await writeFile(join(dir, '.build/plugin.cjs'), compiled.code);
  let compiler = process.env.EXTISM_JS;
  if (!compiler) {
    const local = resolve(
      packageRoot,
      `.tools/extism-js${process.platform === 'win32' ? '.exe' : ''}`,
    );
    compiler = await stat(local).then(
      () => local,
      () => 'extism-js',
    );
  }
  await exec(
    compiler,
    [
      join(dir, '.build/plugin.cjs'),
      '-i',
      join(dir, 'src/plugin.d.ts'),
      '-o',
      join(dir, manifest.entrypoints.wasm),
    ],
    dir,
  );
  await validate(dir);
  console.log(`Built ${manifest.id}@${manifest.version}`);
  return manifest;
}

async function collect(dir, path, files) {
  if (!safePath(path)) throw new Error(`Unsafe package path: ${path}`);
  const absolute = join(dir, path);
  const info = await lstat(absolute);
  if (info.isSymbolicLink()) throw new Error(`Package contains a symbolic link: ${path}`);
  if (info.isDirectory()) {
    for (const child of (await readdir(absolute)).sort())
      await collect(dir, `${path}/${child}`, files);
  } else {
    if (!info.isFile() || info.size > 64 * 1024 * 1024)
      throw new Error(`Invalid package file: ${path}`);
    files[path] = new Uint8Array(await readFile(absolute));
  }
}

async function pack(dir) {
  const manifest = await validate(dir);
  const files = {};
  for (const path of [
    'manifest.json',
    manifest.entrypoints.wasm,
    'ui',
    'database',
    'icon.svg',
    'README.md',
  ]) {
    try {
      if (!Object.hasOwn(files, path)) await collect(dir, path, files);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const names = new Set();
  let expanded = 0;
  for (const [path, bytes] of Object.entries(files)) {
    if (names.has(path.toLowerCase())) throw new Error(`Case-colliding package path: ${path}`);
    names.add(path.toLowerCase());
    expanded += bytes.length;
  }
  if (expanded > 128 * 1024 * 1024) throw new Error('Package exceeds 128 MiB.');
  const privateKeyPath = option('sign-key');
  if (privateKeyPath) {
    const keyId = option('key-id');
    if (!keyId) throw new Error('--key-id is required for signed packages.');
    const checksums = Object.fromEntries(
      Object.keys(files)
        .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
        .map((path) => [path, hash(files[path])]),
    );
    const key = createPrivateKey(await readFile(resolve(invocationRoot, privateKeyPath)));
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Use an Ed25519 signing key.');
    files['signature.json'] = strToU8(
      JSON.stringify({
        algorithm: 'Ed25519',
        keyId,
        files: checksums,
        signature: sign(null, Buffer.from(JSON.stringify(checksums)), key).toString('base64'),
      }),
    );
  }
  const output = option('out')
    ? resolve(invocationRoot, option('out'))
    : join(dir, 'dist', `${manifest.id}-${manifest.version}.workspace-plugin`);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, zipSync(files, { level: 6 }));
  console.log(`Packed ${output}`);
  return output;
}

async function create(dir) {
  await mkdir(dir, { recursive: true });
  if ((await readdir(dir)).length)
    throw new Error('Choose an empty directory so existing files are not overwritten.');
  try {
    await stat(join(dir, 'manifest.json'));
    throw new Error('This directory already contains a plugin.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const id = option('id') ?? 'com.example.myplugin';
  const dbNamespace = id.split('.').at(-1).replaceAll('-', '_').slice(0, 32).padEnd(2, '_');
  const manifest = {
    id,
    name: option('name') ?? 'My Plugin',
    version: '1.0.0',
    apiVersion: '1.x',
    dbNamespace,
    entrypoints: { wasm: 'engine.wasm' },
    permissions: ['storage.own'],
    contributes: {
      widgets: [{ id: 'hello', name: 'Hello', entrypoint: 'render', defaultSize: { w: 4, h: 3 } }],
    },
  };
  ManifestSchema.parse(manifest);
  await mkdir(join(dir, 'src'), { recursive: true });
  await mkdir(join(dir, 'database'), { recursive: true });
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await writeFile(
    join(dir, 'database/schema.json'),
    JSON.stringify({ schemaVersion: 1, tables: [] }, null, 2),
  );
  await writeFile(
    join(dir, 'src/index.ts'),
    `import { output } from '@workspace/plugin-sdk';\nexport function render() { output({ type: 'Text', props: { text: 'Hello, Islune!' } }); }\n`,
  );
  await writeFile(
    join(dir, 'src/plugin.d.ts'),
    'declare module "main" { export function render(): I32; }\n',
  );
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify(
      {
        name: id,
        private: true,
        type: 'module',
        dependencies: { '@workspace/plugin-sdk': 'workspace:*' },
      },
      null,
      2,
    ),
  );
  console.log(`Created ${dir}`);
}

async function development(dir) {
  await compile(dir);
  await pack(dir);
  console.log(
    'Watching source; install the resulting package from Islune → Plugins. Bump version before an update.',
  );
  let pending = false;
  for await (const event of watch(join(dir, 'src'), { recursive: true })) {
    if (!event.filename || pending) continue;
    pending = true;
    try {
      await compile(dir);
      await pack(dir);
    } catch (error) {
      console.error(error.message);
    } finally {
      pending = false;
    }
  }
}

try {
  if (command === 'create') await create(directory);
  else if (command === 'build') await compile(directory);
  else if (command === 'validate') {
    const manifest = await validate(directory);
    console.log(`Valid ${manifest.id}@${manifest.version}`);
  } else if (command === 'pack') await pack(directory);
  else if (command === 'dev') await development(directory);
  else
    console.log(
      'workspace-plugin <create|dev|build|validate|pack> [directory] [--out file] [--id com.example.plugin] [--sign-key key.pem --key-id publisher]',
    );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
