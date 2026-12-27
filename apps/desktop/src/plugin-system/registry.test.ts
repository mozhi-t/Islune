import { expect, it } from 'vitest';
import { LayoutGrid, resolveIcon } from '@islune/ui/icons';
import { destinations, embeddedRedirect, pluginIcon, resourceTarget } from './registry';

function documentPlugin(pageIcon?: string, sidebarIcon?: string) {
  return {
    id: 'example.documents',
    name: '文档',
    enabled: true,
    version: '1',
    manifest: {
      contributes: {
        pages: [{ id: 'editor', icon: pageIcon }],
        sidebar: [{ pageId: 'editor', icon: sidebarIcon }],
      },
    },
  };
}

it('resolves Lucide names and aliases without individual host registrations', () => {
  for (const name of ['file-text', 'book-open', 'telescope', 'grid-3x3', 'alarm-check']) {
    const plugin = documentPlugin(name);
    const icon = pluginIcon(plugin);
    expect(icon).not.toBe(LayoutGrid);
    expect(pluginIcon(plugin.manifest)).toBe(icon);
    expect(destinations([plugin])[1].icon).toBe(icon);
  }
  expect(resolveIcon('FileText')).toBe(resolveIcon('file-text'));
  expect(resolveIcon('Grid3x3')).toBe(resolveIcon('grid-3x3'));
});

it('keeps page and sidebar choices separate and falls back to the other valid icon', () => {
  const plugin = documentPlugin('binoculars', 'camera');
  expect(pluginIcon(plugin)).toBe(resolveIcon('binoculars'));
  expect(destinations([plugin])[1].icon).toBe(resolveIcon('camera'));
  expect(destinations([documentPlugin('camera', 'invalid')])[1].icon).toBe(resolveIcon('camera'));
  expect(pluginIcon(documentPlugin(undefined, 'camera'))).toBe(resolveIcon('camera'));
});

it('shows the active plugin icons when the installation snapshot is stale', () => {
  const plugin = documentPlugin('book-open', 'book-open');
  const active = {
    pages: [
      { pluginId: 'another.plugin', id: 'editor', icon: 'pencil' },
      { pluginId: plugin.id, id: 'editor', icon: 'file-text' },
    ],
    sidebar: [
      { pluginId: plugin.id, pageId: 'other', icon: 'plus' },
      { pluginId: plugin.id, pageId: 'editor', icon: 'notebook' },
    ],
  };
  expect(destinations([plugin], false, active)[1].icon).toBe(resolveIcon('notebook'));
  expect(pluginIcon(plugin, active)).toBe(resolveIcon('file-text'));
  expect(pluginIcon(plugin, { pages: [active.pages[0]] })).toBe(resolveIcon('book-open'));
  expect(destinations([plugin])[1].icon).toBe(resolveIcon('book-open'));
});

it('falls back for unknown or malformed names, object properties and paths', () => {
  for (const name of [
    undefined,
    '',
    'missing-icon',
    '__proto__',
    'constructor',
    'toString',
    '../camera',
    'https://example.com/camera.svg',
    'createLucideIcon',
    'x'.repeat(65),
  ]) {
    expect(resolveIcon(name)).toBeUndefined();
    const plugin = documentPlugin(name, name);
    expect(pluginIcon(plugin)).toBe(LayoutGrid);
    expect(destinations([plugin])[1].icon).toBe(LayoutGrid);
  }
  expect(resolveIcon({ name: 'camera' })).toBeUndefined();
});

it('opens notifications on the contributing plugin page and passes the resource as data', () => {
  const plugin = {
    id: 'example.library',
    name: '借阅',
    enabled: true,
    version: '1',
    manifest: { contributes: { pages: [{ id: 'catalog' }] } },
  };
  const ref = { pluginId: plugin.id, resourceId: 'item&a=1' };
  const link = resourceTarget(destinations([plugin], true), ref);
  expect(link?.url).toBe('/plugin/example.library/catalog?id=item%26a%3D1');
  expect(link?.state.pluginPayload).toEqual({ resourceId: ref.resourceId });
  expect(resourceTarget(destinations([{ ...plugin, enabled: false }], true), ref)).toBeUndefined();
  expect(
    resourceTarget(destinations([plugin], true), { ...ref, pluginId: 'example.unknown' }),
  ).toBeUndefined();
});

it('uses the same embedded surface for all publishers and protects existing routes', () => {
  const makePlugin = (id: string, managed: boolean) => ({
    id,
    managed,
    name: id,
    enabled: true,
    version: '1.0.0',
    manifest: {
      entrypoints: { ui: 'ui/index.html', surface: 'embedded' },
      contributes: { pages: [{ id: 'library' }, { id: 'settings' }] },
    },
  });
  const local = makePlugin('org.example.library', false);
  const catalog = makePlugin('com.publisher.library', true);
  for (const [first, second] of [
    [local, catalog],
    [catalog, local],
  ]) {
    const pages = destinations([first, second]).filter((page) => page.plugin);
    expect(embeddedRedirect(pages, '/plugin/' + first.id + '/library')).toBe('/library');
    expect(embeddedRedirect(pages, '/plugin/' + second.id + '/library')).toBeUndefined();
    expect(embeddedRedirect(pages, '/plugin/' + first.id + '/settings')).toBeUndefined();
    expect(embeddedRedirect(pages, '/library')).toBeUndefined();
    expect(pages.every((page) => page.embedded)).toBe(true);
    expect(pages.map((page) => page.path)).toEqual([
      '/library',
      '/plugin/' + first.id + '/settings',
      '/plugin/' + second.id + '/library',
      '/plugin/' + second.id + '/settings',
    ]);
  }
});
