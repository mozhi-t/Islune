import { cp, readFile, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwindcss from '@tailwindcss/postcss';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** Plain HTML pages keep working; src/ui.tsx opts into the bundled React entrypoint. */
export async function buildPluginUI(directory, manifest) {
  const entry = join(directory, 'src/ui.tsx');
  const exists = await stat(entry).then(
    () => true,
    (error) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    },
  );
  if (!exists) return;
  if (!manifest.entrypoints.ui)
    throw new Error('src/ui.tsx requires entrypoints.ui in manifest.json.');
  const sdk = resolve(root, 'packages/plugin-sdk/src');
  const sdkRoot = dirname(sdk);
  const sdkPackage = JSON.parse(await readFile(join(sdkRoot, 'package.json'), 'utf8'));
  const imports = new Map(
    Object.entries(sdkPackage.exports).map(([key, value]) => [
      `@workspace/plugin-sdk${key.slice(1)}`,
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
    outfile: join(directory, 'ui/plugin-ui.js'),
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
          builder.onResolve({ filter: /^@workspace\/plugin-sdk(?:\/|$)/ }, ({ path }) =>
            imports.has(path) ? { path: imports.get(path) } : undefined,
          );
          // Independent plugins receive compiled HeroUI CSS and need no Tailwind setup.
          builder.onLoad(
            { filter: /[\\/]packages[\\/]ui[\\/]src[\\/]plugin\.css$/ },
            async ({ path }) => {
              const css = await postcss([tailwindcss({ base: root })]).process(
                await readFile(path, 'utf8'),
                { from: path },
              );
              return { contents: css.css, loader: 'css', resolveDir: dirname(path) };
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
