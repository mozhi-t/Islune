#!/usr/bin/env node
import { readFile, writeFile, mkdir, readdir, stat, watch, lstat } from 'node:fs/promises';
import { resolve, relative, dirname, join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, sign, createPrivateKey } from 'node:crypto';
import { spawn } from 'node:child_process';
import { build as esbuild, transform } from 'esbuild';
import { assertHostImport, hostInterface } from './host-interface.mjs';
import { assertExportContract } from './export-contract.mjs';
import { buildPluginUI, checkPluginBundles } from './ui-build.mjs';
import { zipSync, strToU8 } from 'fflate';
import {
  ManifestSchema,
  WidgetsFileSchema,
  parsePluginSettings,
  parseDatabaseSchema,
  PLUGIN_SYSTEM,
} from '@islune/plugin-protocol';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const args = process.argv.slice(2);
const command = args.shift() ?? 'help';
const positional = args.filter(
  (arg, i) =>
    !arg.startsWith('--') && (i === 0 || !args[i - 1].startsWith('--') || args[i - 1] === '--ui'),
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
  const source = await json(join(dir, 'manifest.json'));
  if (source.contributes && Object.hasOwn(source.contributes, 'widgets'))
    throw new Error('Declare widgets in widgets.json.');
  const file = await readFile(join(dir, 'widgets.json')).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (file) {
    if (file.length > 128 * 1024) throw new Error('widgets.json exceeds 128 KiB.');
    const { widgets } = WidgetsFileSchema.parse(JSON.parse(file.toString('utf8')));
    source.contributes = { ...source.contributes, widgets };
  }
  const manifest = ManifestSchema.parse(source);
  if (
    manifest.id.startsWith('app.islune.') ||
    manifest.dbNamespace.startsWith('core') ||
    ['sqlite', 'main', 'temp'].includes(manifest.dbNamespace)
  )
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

async function readDatabaseSchema(dir, manifest) {
  const file = join(dir, 'database/schema.json');
  const source = await readFile(file).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (source && source.length > 256 * 1024) throw new Error('Database schema exceeds 256 KiB.');
  const baseline = option('previous-schema');
  if (args.includes('--previous-schema') && (!baseline || baseline.startsWith('--')))
    throw new Error('Missing --previous-schema path.');
  const previous = baseline
    ? await json(resolve(invocationRoot, baseline))
    : await json(join(dir, 'database/schema.previous.json')).catch((error) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
  const schema = parseDatabaseSchema(
    source ? JSON.parse(source.toString('utf8')) : { schemaVersion: 1, tables: [] },
    previous,
  );
  if (schema.migrations?.length && manifest.systemVersion === '1.0')
    throw new Error('Database migrations require systemVersion 1.1.');
  if (
    manifest.systemVersion !== '1.0' &&
    schema.procedures?.upgradeRecord &&
    !schema.migrations?.length
  )
    throw new Error('upgradeRecord requires migrations.');
  if (
    (schema.tables.length ||
      schema.migrations?.length ||
      schema.maintenance ||
      schema.migrate ||
      Object.keys(schema.procedures ?? {}).length) &&
    !manifest.permissions.includes('storage.own')
  )
    throw new Error('Database declarations require storage.own.');
  const names = new Set(schema.tables.map((t) => t.name));
  for (const step of (schema.migrations ?? []).flatMap((m) => m.steps)) {
    if (step.op === 'renameTable') names.add(step.from);
    if (step.op === 'retireTable') names.add(step.table);
  }
  for (const logical of names) {
    const name = manifest.dbNamespace + '_' + logical;
    if (name.length > 64 || /^(core|sqlite|main|temp)_/.test(name))
      throw new Error('Reserved or oversized physical table name ' + name);
  }
  return schema;
}

function checkHooks(schema, exported) {
  const hooks = [
    schema.migrate,
    schema.maintenance,
    ...Object.values(schema.procedures ?? {}),
    ...schema.tables.flatMap((table) => [table.onWrite, table.onIndex]),
  ];
  for (const hook of hooks) {
    if (hook !== undefined && !exported.includes(hook))
      throw new Error('Missing transaction entrypoint: ' + hook);
  }
}

async function validate(dir, requireWasm = true) {
  const manifest = await manifestAt(dir);
  const settings = await readFile(join(dir, 'settings.json')).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (settings) {
    if (settings.length > 128 * 1024) throw new Error('Settings declaration exceeds 128 KiB.');
    parsePluginSettings(JSON.parse(settings.toString('utf8')), manifest.entrypoints.actions);
  }
  const schema = await readDatabaseSchema(dir, manifest);
  if (requireWasm) {
    const wasm = await readFile(join(dir, manifest.entrypoints.wasm));
    if (!wasm.subarray(0, 8).equals(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])))
      throw new Error('The logic entrypoint is not WebAssembly. Run build first.');
    checkHooks(
      schema,
      WebAssembly.Module.exports(new WebAssembly.Module(wasm))
        .filter((item) => item.kind === 'function')
        .map((item) => item.name),
    );
  }
  for (const file of [
    manifest.entrypoints.ui,
    manifest.entrypoints.mobileUi,
    ...manifest.contributes.pages.flatMap((page) => [page.path, page.mobilePath]),
  ]) {
    if (file && !(await stat(join(dir, file))).isFile()) throw new Error('Invalid page: ' + file);
  }
  if (requireWasm) await checkPluginBundles(dir);
  return { manifest, schema };
}

async function compile(dir) {
  const { manifest, schema } = await validate(dir, false);
  await mkdir(join(dir, '.build'), { recursive: true });
  await mkdir(dirname(join(dir, manifest.entrypoints.wasm)), { recursive: true });
  // ESM metadata exposes entrypoint exports without executing untrusted JS.
  // CJS metadata reports no names, so validate first and then transform to CJS.
  const bundle = await esbuild({
    entryPoints: [join(dir, 'src/index.ts')],
    outfile: join(dir, '.build/plugin.cjs'),
    alias: { '@islune/plugin-sdk': resolve(packageRoot, 'packages/plugin-sdk/src/index.ts') },
    bundle: true,
    platform: 'neutral',
    format: 'esm',
    target: 'es2020',
    logLevel: 'info',
    metafile: true,
    write: false,
  });
  const exported = Object.values(bundle.metafile.outputs).flatMap((output) => output.exports);
  const declarations = await readFile(join(dir, 'src/plugin.d.ts'), 'utf8');
  assertExportContract(exported, declarations, manifest);
  const compilerInterface = join(dir, '.build/plugin.d.ts');
  await writeFile(compilerInterface, hostInterface(declarations));
  checkHooks(schema, exported);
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
      compilerInterface,
      '-o',
      join(dir, manifest.entrypoints.wasm),
    ],
    dir,
  );
  if (compiled.code.includes('.islune_request('))
    assertHostImport(await readFile(join(dir, manifest.entrypoints.wasm)));
  await buildPluginUI(dir, manifest);
  await validate(dir);
  console.log(`Built ${manifest.id}@${manifest.version}`);
  return manifest;
}

async function collect(dir, path, files) {
  if (path === 'database/schema.previous.json') return;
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
  const { manifest } = await validate(dir);
  const files = {};
  for (const path of [
    'manifest.json',
    'widgets.json',
    'settings.json',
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
  // Compile the widget file into the host's signed contribution registry.
  if (files['widgets.json']) {
    const source = JSON.parse(new TextDecoder().decode(files['manifest.json']));
    source.contributes = { ...source.contributes, widgets: manifest.contributes.widgets };
    files['manifest.json'] = strToU8(JSON.stringify(source));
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
  if (manifest.id.startsWith('official.') && !privateKeyPath)
    throw new Error('Official plugin packages require an official signing key.');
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
    : join(dir, 'dist', `${manifest.id}-${manifest.version}.islune-plugin`);
  if (!output.endsWith('.islune-plugin')) throw new Error('Use the .islune-plugin extension.');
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
  if (id.startsWith('official.')) throw new Error('Choose a third-party plugin ID.');
  const withUi = args.includes('--ui');
  const dbNamespace = id.split('.').at(-1).replaceAll('-', '_').slice(0, 32).padEnd(2, '_');
  const manifest = {
    id,
    name: option('name') ?? 'My Plugin',
    version: '1.0.0',
    apiVersion: '1.x',
    systemVersion: PLUGIN_SYSTEM.version,
    dbNamespace,
    entrypoints: { wasm: 'engine.wasm', ...(withUi ? { ui: 'ui/index.html' } : {}) },
    permissions: ['storage.own'],
    contributes: {
      ...(withUi ? { pages: [{ id: 'main', name: option('name') ?? 'My Plugin' }] } : {}),
    },
  };
  ManifestSchema.parse(manifest);
  await mkdir(join(dir, 'src'), { recursive: true });
  await mkdir(join(dir, 'database'), { recursive: true });
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await writeFile(
    join(dir, 'widgets.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        widgets: [
          {
            id: 'hello',
            name: 'Hello',
            entrypoint: 'render',
            defaultSize: { w: 2, h: 2 },
            preview: { value: 'Hello' },
          },
        ],
      },
      null,
      2,
    ),
  );
  await writeFile(
    join(dir, 'settings.json'),
    JSON.stringify({ schemaVersion: 1, groups: [] }, null, 2),
  );
  await writeFile(
    join(dir, 'database/schema.json'),
    JSON.stringify({ schemaVersion: 1, tables: [] }, null, 2),
  );
  await writeFile(
    join(dir, 'src/index.ts'),
    `import { output } from '@islune/plugin-sdk';\nexport function render() { output({ type: 'Text', props: { text: 'Hello, Islune!' } }); }\n`,
  );
  await writeFile(
    join(dir, 'src/plugin.d.ts'),
    `declare type I32 = number;
declare type I64 = bigint;
declare module 'main' { export function render(): I32; }
declare module 'extism:host' {
  interface user { islune_request(ptr: I64): I64; }
}
`,
  );
  if (withUi) {
    await mkdir(join(dir, 'ui'), { recursive: true });
    await writeFile(
      join(dir, 'ui/index.html'),
      `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Islune Plugin</title>
  <link rel="stylesheet" href="./plugin-ui.css" />
</head>
<body><div id="root"></div><script type="module" src="./plugin-ui.js"></script></body>
</html>
`,
    );
    await writeFile(
      join(dir, 'src/ui.tsx'),
      `import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, Field, Slider, Switch, PluginUIProvider } from '@islune/plugin-sdk/ui';
import '@islune/plugin-sdk/ui/styles.css';
import { invokePlugin } from '@islune/plugin-sdk';

function Page() {
  const [enabled, setEnabled] = useState(true);
  const [value, setValue] = useState(50);
  const [message, setMessage] = useState('Hello, Islune!');
  return <main style={{ maxWidth: 640, margin: '40px auto', padding: 24, display: 'grid', gap: 24 }}>
    <h1>{message}</h1>
    <Field label="启用"><Switch checked={enabled} onChange={e => setEnabled(e.target.checked)} /></Field>
    <Field label={'数值 ' + value}><Slider value={value} onChange={e => setValue(e.target.valueAsNumber)} /></Field>
    <Button onClick={() => { void invokePlugin<{ props: { text: string } }>('render').then(result => setMessage(result.props.text)).catch(error => setMessage(String(error))); }}>调用插件逻辑</Button>
    <label>自定义界面<textarea placeholder="在这里使用自己的 HTML、CSS 或其他组件库" /></label>
  </main>;
}
createRoot(document.getElementById('root')!).render(<PluginUIProvider><Page /></PluginUIProvider>);
`,
    );
  }
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify(
      {
        name: id,
        private: true,
        type: 'module',
        dependencies: {
          '@islune/plugin-sdk': 'workspace:*',
          ...(withUi ? { react: '^19.0.0', 'react-dom': '^19.0.0' } : {}),
        },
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
  for await (const event of watch(dir, { recursive: true })) {
    if (!event.filename || pending) continue;
    const path = event.filename.replaceAll('\\', '/');
    if (
      !path.startsWith('src/') &&
      !path.startsWith('database/') &&
      !['manifest.json', 'settings.json', 'widgets.json'].includes(path)
    )
      continue;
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
  else if (command === 'check-schema') {
    const manifest = await manifestAt(directory);
    const schema = await readDatabaseSchema(directory, manifest);
    console.log('Valid database schema ' + manifest.id + ' v' + schema.schemaVersion);
  } else if (command === 'validate') {
    const { manifest } = await validate(directory);
    console.log(`Valid ${manifest.id}@${manifest.version}`);
  } else if (command === 'pack') await pack(directory);
  else if (command === 'dev') await development(directory);
  else
    console.log(
      'islune-plugin <create|dev|build|check-schema|validate|pack> [directory] [--previous-schema file] [--ui] [--out file] [--id com.example.plugin] [--sign-key key.pem --key-id publisher]',
    );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
