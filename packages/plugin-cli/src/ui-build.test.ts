import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildPluginUI, checkPluginBundles } from './ui-build.mjs';

const temporary: string[] = [];
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'islune-plugin-ui-'));
  temporary.push(directory);
  await mkdir(join(directory, 'src'));
  return directory;
}
afterEach(async () => {
  for (const directory of temporary.splice(0)) {
    if (
      dirname(resolve(directory)) !== resolve(tmpdir()) ||
      !basename(directory).startsWith('islune-plugin-ui-')
    )
      throw new Error('Unexpected test directory');
    await rm(directory, { recursive: true, force: true });
  }
});

describe('plugin page bundling', () => {
  it('bundles all host visual-library subpaths and the whiteboard fonts offline', async () => {
    const directory = await fixture();
    await writeFile(
      join(directory, 'src/ui.tsx'),
      `
      export { web, invokePlugin } from '@islune/plugin-sdk';
      export { Plus } from '@islune/plugin-sdk/ui/icons';
      export { BarChart, Bar, ResponsiveContainer } from '@islune/plugin-sdk/ui/charts';
      export { EditorContent, StarterKit, TableKit, TaskList, TaskItem, Markdown } from '@islune/plugin-sdk/ui/editor';
      export { Excalidraw } from '@islune/plugin-sdk/ui/whiteboard';
      export { GridLayout } from '@islune/plugin-sdk/ui/grid';
      import '@islune/plugin-sdk/ui/styles.css';
      import '@islune/plugin-sdk/ui/whiteboard/styles.css';
      import '@islune/plugin-sdk/ui/grid/styles.css';
    `,
    );
    await buildPluginUI(directory, { entrypoints: { ui: 'ui/index.html' } });
    const js = await readFile(join(directory, 'ui/plugin-ui.js'), 'utf8');
    const css = await readFile(join(directory, 'ui/plugin-ui.css'), 'utf8');
    expect(js).not.toContain('@islune/plugin-sdk');
    expect(js).toContain('host.request');
    expect(js).not.toContain('islune_request');
    expect(css).toContain('.excalidraw');
    expect(css).toContain('.react-grid-layout');
    expect(
      (await readdir(join(directory, 'ui/excalidraw/fonts'), { recursive: true })).some((file) =>
        file.endsWith('.woff2'),
      ),
    ).toBe(true);
  }, 120_000);
  it('creates a buildable UI scaffold and declares the SDK host function', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'islune-plugin-ui-'));
    temporary.push(directory);
    await promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('./cli.mjs', import.meta.url)),
        'create',
        '--ui',
        directory,
        '--id',
        'com.example.generated',
      ],
      { windowsHide: true },
    );
    const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'));
    expect(manifest.entrypoints.ui).toBe('ui/index.html');
    const declarations = await readFile(join(directory, 'src/plugin.d.ts'), 'utf8');
    expect(declarations).toContain("declare module 'extism:host'");
    expect(declarations).toContain('islune_request(ptr: I64): I64');
    await buildPluginUI(directory, manifest);
    expect(await readFile(join(directory, 'ui/index.html'), 'utf8')).toContain('./plugin-ui.js');
    expect(await readFile(join(directory, 'ui/plugin-ui.js'), 'utf8')).toContain('IsluneHost');
  }, 120_000);
  it('builds separate desktop and mobile browser entries and styles', async () => {
    const directory = await fixture();
    await writeFile(
      join(directory, 'src/ui.tsx'),
      "import './base.css'; export const label='desktop-only';",
    );
    await writeFile(
      join(directory, 'src/ui.mobile.tsx'),
      "import './phone.css'; export const label='mobile-only';",
    );
    await writeFile(join(directory, 'src/base.css'), '.desktop {display:flex}');
    await writeFile(join(directory, 'src/phone.css'), '.mobile {display:grid}');
    await buildPluginUI(directory, {
      entrypoints: { ui: 'ui/index.html', mobileUi: 'ui/phone.html' },
    });
    for (const suffix of ['', '.mobile']) {
      const label = suffix ? 'mobile' : 'desktop';
      const js = await readFile(join(directory, 'ui/plugin-ui' + suffix + '.js'), 'utf8');
      expect(js).toContain(label + '-only');
      expect(js).not.toContain(suffix ? 'desktop-only' : 'mobile-only');
      expect(await readFile(join(directory, 'ui/plugin-ui' + suffix + '.css'), 'utf8')).toContain(
        '.' + label,
      );
    }
  });
  it('prevents packaging an unbuilt mobile module but accepts static pages', async () => {
    const directory = await fixture();
    await expect(checkPluginBundles(directory)).resolves.toBeUndefined();
    await writeFile(join(directory, 'src/ui.mobile.tsx'), "export const label='entry';");
    await expect(checkPluginBundles(directory)).rejects.toThrow('plugin-ui.mobile.js');
    await buildPluginUI(directory, {
      entrypoints: { ui: 'ui/index.html', mobileUi: 'ui/mobile.html' },
    });
    await expect(checkPluginBundles(directory)).resolves.toBeUndefined();
  });
  it('requires a mobile entry in the manifest and accepts a per-page override', async () => {
    const directory = await fixture();
    await writeFile(join(directory, 'src/ui.mobile.tsx'), "export const label='mobile-only';");
    const entrypoints = { ui: 'ui/index.html' };
    await expect(buildPluginUI(directory, { entrypoints })).rejects.toThrow('mobileUi');
    await buildPluginUI(directory, {
      entrypoints,
      contributes: { pages: [{ mobilePath: 'ui/nested/mobile.html' }] },
    });
    expect(await readFile(join(directory, 'ui/plugin-ui.mobile.js'), 'utf8')).toContain(
      'mobile-only',
    );
  });
  it('preserves plain HTML and WASM-only plugins', async () => {
    expect(await buildPluginUI(await fixture(), { entrypoints: {} })).toBeUndefined();
  });
  it('rejects a browser entry without a declared plugin page', async () => {
    const directory = await fixture();
    await writeFile(join(directory, 'src/ui.tsx'), 'export {};');
    await expect(buildPluginUI(directory, { entrypoints: {} })).rejects.toThrow('entrypoints.ui');
  });
  it('bundles the public SDK and ordinary CSS without Tailwind or a repository-relative import', async () => {
    const directory = await fixture();
    await writeFile(
      join(directory, 'src/ui.tsx'),
      `export * from '@islune/plugin-sdk/ui'; import '@islune/plugin-sdk/ui/styles.css';`,
    );
    await buildPluginUI(directory, { entrypoints: { ui: 'ui/index.html' } });
    const css = await readFile(join(directory, 'ui/plugin-ui.css'), 'utf8');
    const js = await readFile(join(directory, 'ui/plugin-ui.js'), 'utf8');
    expect(css).toContain('--accent');
    expect(css).toContain('.switch__thumb');
    expect(css).toContain('.modal__backdrop');
    expect(css).not.toContain('@apply');
    const imports = css.match(/@import[^;]+;/g);
    expect(imports).toHaveLength(1);
    expect(imports?.[0]).toContain('/islune-host/fonts/harmonyos-sans.css');
    expect(css).not.toMatch(/@source\b|@font-face/);
    expect(js).toContain('PluginUIProvider');
    expect(js).not.toContain('@islune/plugin-sdk');
  }, 120_000);
  it('allows plugins to load the host font without bundling the shared UI', async () => {
    const directory = await fixture();
    await writeFile(join(directory, 'src/ui.tsx'), `import '@islune/plugin-sdk/ui/fonts.css';`);
    await buildPluginUI(directory, { entrypoints: { ui: 'ui/index.html' } });
    const css = await readFile(join(directory, 'ui/plugin-ui.css'), 'utf8');
    expect(css.trim()).toMatch(/^@import\s*['"]\/islune-host\/fonts\/harmonyos-sans\.css['"];$/);
    expect((await readdir(join(directory, 'ui'))).sort()).toEqual([
      'plugin-ui.css',
      'plugin-ui.js',
    ]);
  });
});
