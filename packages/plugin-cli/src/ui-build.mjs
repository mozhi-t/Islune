import { cp, readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const entries = [
  { source: 'src/ui.tsx', output: 'ui/plugin-ui.js', mobile: false },
  { source: 'src/ui.mobile.tsx', output: 'ui/plugin-ui.mobile.js', mobile: true },
];

async function localFile(path) {
  try {
    const info = await stat(path);
    return info.isFile() ? info : undefined;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// Plain HTML stays valid. When a source entry opts into bundling, an empty
// or missing generated script should never make it into the package.
export async function checkPluginBundles(directory) {
  for (const { source, output } of entries) {
    if (!(await localFile(join(directory, source)))) continue;
    const built = await localFile(join(directory, output));
    if (!built?.size) throw new Error('Missing ' + output + '. Run build before packing.');
  }
}

export async function buildPluginUI(directory, manifest) {
  let first;
  const styles = new Map();
  for (const config of entries) {
    const result = await bundleUI(directory, manifest, config, styles);
    first ??= result;
  }
  return first;
}

async function bundleUI(directory, manifest, { source, output, mobile }, styles) {
  const entry = join(directory, source);
  if (!(await localFile(entry))) return;
  if (!manifest.entrypoints.ui)
    throw new Error('src/ui.tsx requires entrypoints.ui in manifest.json.');
  if (
    mobile &&
    !manifest.entrypoints.mobileUi &&
    !manifest.contributes?.pages?.some((page) => page.mobilePath)
  ) {
    throw new Error('src/ui.mobile.tsx requires entrypoints.mobileUi or a page mobilePath.');
  }
  const sdk = resolve(root, 'packages/plugin-sdk/src');
  const sdkRoot = dirname(sdk);
  const sdkPackage = JSON.parse(await readFile(join(sdkRoot, 'package.json'), 'utf8'));
  const imports = new Map(
    Object.entries(sdkPackage.exports).map(([key, value]) => [
      `${sdkPackage.name}${key.slice(1)}`,
      resolve(sdkRoot, value),
    ]),
  );
  const pluginRequire = createRequire(join(directory, 'package.json'));
  const sdkRequire = createRequire(join(sdk, 'index.ts'));
  const dependency = (name) => {
    try {
      return dirname(pluginRequire.resolve(`${name}/package.json`));
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
      return dirname(sdkRequire.resolve(`${name}/package.json`));
    }
  };
  const result = await build({
    entryPoints: [entry],
    outfile: join(directory, output),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    conditions: ['browser', 'production', 'module'],
    target: 'es2022',
    jsx: 'automatic',
    // All official and third-party components share the plugin's React instance.
    alias: { react: dependency('react'), 'react-dom': dependency('react-dom') },
    minify: true,
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env.DEV': 'false',
      'import.meta.env.PROD': 'true',
      'import.meta.env.MODE': '"production"',
    },
    metafile: true,
    external: ['/islune-host/fonts/harmonyos-sans.css'],
    loader: { '.woff2': 'file', '.woff': 'file', '.png': 'file', '.svg': 'file' },
    assetNames: 'assets/[name]-[hash]',
    plugins: [
      {
        name: 'islune-plugin-sdk',
        setup(builder) {
          builder.onResolve({ filter: /^@islune\/plugin-sdk(?:\/|$)/ }, ({ path }) =>
            imports.has(path) ? { path: imports.get(path) } : undefined,
          );
          // Independent plugins receive compiled HeroUI CSS and need no Tailwind setup.
          builder.onLoad(
            { filter: /[\\/]packages[\\/]ui[\\/]src[\\/]plugin\.css$/ },
            async ({ path }) => {
              if (styles.has(path)) return styles.get(path);
              const css = await postcss([tailwindcss({ base: root })]).process(
                await readFile(path, 'utf8'),
                { from: path },
              );
              const bundled = { contents: css.css, loader: 'css', resolveDir: dirname(path) };
              styles.set(path, bundled);
              return bundled;
            },
          );
        },
      },
    ],
    logLevel: 'info',
  });
  if (Object.keys(result.metafile.inputs).some((path) => path.includes('@excalidraw'))) {
    const uiRequire = createRequire(join(root, 'packages/ui/package.json'));
    const fonts = join(dirname(uiRequire.resolve('@excalidraw/excalidraw')), 'fonts');
    await cp(fonts, join(directory, 'ui/excalidraw/fonts'), { recursive: true });
  }
  return result;
}
