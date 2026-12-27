import { expect, it } from 'vitest';
import { destinations, embeddedRedirect, resourceTarget } from './registry';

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
