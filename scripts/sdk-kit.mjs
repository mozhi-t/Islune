import { execFileSync } from 'node:child_process';
import { cp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLUGIN_SYSTEM } from '../packages/plugin-protocol/src/system.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(process.argv[2] ?? 'dist/islune-plugin-sdk-' + PLUGIN_SYSTEM.version);
await mkdir(output, { recursive: true });
if ((await readdir(output)).length) throw new Error('Choose an empty SDK output directory.');
const copy = (name) =>
  cp(join(root, name), join(output, name), {
    recursive: true,
    filter: (path) => !path.endsWith('.test.ts'),
  });
const rootPackage = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const sdkPackage = JSON.parse(
  await readFile(join(root, 'packages/plugin-sdk/package.json'), 'utf8'),
);
const manifest = {
  name: 'islune-plugin-development',
  private: true,
  type: 'module',
  version: sdkPackage.version,
  packageManager: rootPackage.packageManager,
  engines: rootPackage.engines,
  scripts: { plugin: rootPackage.scripts.plugin },
  devDependencies: { typescript: rootPackage.devDependencies.typescript },
};
await writeFile(join(output, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
await writeFile(
  join(output, 'pnpm-workspace.yaml'),
  "packages:\n  - packages/*\n  - plugins/*\nallowBuilds:\n  esbuild: true\n  '@tailwindcss/oxide': true\noverrides:\n  '@radix-ui/react-tabs': '^1.1.0'\npatchedDependencies:\n  react-grid-layout@2.3.0: patches/react-grid-layout@2.3.0.patch\n",
);
for (const pkg of ['plugin-protocol', 'plugin-cli', 'plugin-sdk', 'ui']) {
  const base = 'packages/' + pkg + '/';
  for (const file of [
    'src',
    'package.json',
    ...(pkg === 'ui' ? ['third-party', 'public'] : ['tsconfig.json']),
  ])
    await copy(base + file);
}
for (const name of [
  'LICENSE',
  'tsconfig.base.json',
  'patches/react-grid-layout@2.3.0.patch',
  'packages/plugin-protocol/schemas',
  'docs/plugin-development/install-tools.ps1',
  ...[
    'system',
    'data',
    'migrations',
    'permissions',
    'widgets',
    'sdk',
    'manifest',
    'contributions',
    'ui',
    'motion',
  ].map((name) => 'docs/plugin-development/' + name + '.md'),
])
  await copy(name);
await writeFile(
  join(output, 'README.md'),
  '# ' +
    PLUGIN_SYSTEM.name +
    ' ' +
    PLUGIN_SYSTEM.version +
    '\n\nNode 24+ and pnpm 12.6.0 are required. Install Extism JS and Binaryen on PATH or use the Windows setup script.\n\n    pnpm install\n    pnpm plugin create plugins/example --id org.example.library --ui\n    pnpm install\n    pnpm plugin check-schema plugins/example\n    pnpm plugin build plugins/example\n    pnpm plugin validate plugins/example\n    pnpm plugin pack plugins/example\n\n[Development guide](docs/plugin-development/system.md)\n',
);
// Reuse the audited resolutions, letting pnpm prune non-SDK importers.
await copy('pnpm-lock.yaml');
const args = [
  'install',
  '--lockfile-only',
  '--offline',
  '--no-frozen-lockfile',
  '--ignore-scripts',
];
const options = { cwd: output, stdio: 'inherit', windowsHide: true };
if (/pnpm\.[cm]?js$/i.test(process.env.npm_execpath ?? '')) {
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], options);
} else if (process.platform === 'win32') {
  execFileSync('cmd.exe', ['/d', '/c', 'pnpm', ...args], options);
} else {
  execFileSync('pnpm', args, options);
}
console.log('SDK workspace ready at', output);
