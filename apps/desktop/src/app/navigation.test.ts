import { expect, it } from 'vitest';
import { destinations, resourceTarget } from './navigation';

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
