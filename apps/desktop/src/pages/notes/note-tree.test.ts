import { describe, expect, it } from 'vitest';
import { flattenTree, projectTreeMove, treeEntries, ungroupedId } from './note-tree';
const entries = treeEntries(
  [
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B', parent_id: 'a' },
    { id: 'c', name: 'C' },
  ],
  [
    { id: 'x', title: 'X', folder_id: 'a' },
    { id: 'u', title: 'U' },
  ],
);
describe('document tree projections', () => {
  it('walks deeply nested folders once without overflowing the call stack', () => {
    const count = 5000;
    const data = treeEntries(
      Array.from({ length: count }, (_, index) => ({
        id: `folder-${index}`,
        name: `Folder ${index}`,
        parent_id: index ? `folder-${index - 1}` : null,
      })),
      [],
    );
    const flat = flattenTree(
      data,
      new Set(Array.from({ length: count }, (_, index) => `folder-${index}`)),
    );
    expect(flat).toHaveLength(count + 1);
    expect(flat[count - 1]).toMatchObject({ id: `folder-${count - 1}`, depth: count - 1 });
    expect(flat.at(-1)?.id).toBe(ungroupedId);
  });
  it('aligns root groups and hides descendants when collapsed', () => {
    const flat = flattenTree(entries, new Set(['a', 'b', ungroupedId]));
    expect(
      flat
        .filter((entry) => entry.kind !== 'note' && entry.parent === null)
        .map((entry) => entry.depth),
    ).toEqual([0, 0, 0]);
    expect(flattenTree(entries, new Set()).map((entry) => entry.id)).toEqual([
      'a',
      'c',
      ungroupedId,
    ]);
  });
  it('projects between root, child groups and mixed sibling ordering', () => {
    const flat = flattenTree(entries, new Set(['a', 'b', ungroupedId]));
    expect(projectTreeMove(entries, flat, 'note:x', 'folder:c', 0, false)?.move).toEqual({
      kind: 'note',
      id: 'x',
      parentId: 'c',
      before: null,
    });
    expect(projectTreeMove(entries, flat, 'folder:b', 'folder:c', -20, false)?.move).toEqual({
      kind: 'folder',
      id: 'b',
      parentId: null,
      before: { kind: 'folder', id: 'c' },
    });
    expect(projectTreeMove(entries, flat, 'note:x', 'folder:b', 0, false)?.move.before).toEqual({
      kind: 'folder',
      id: 'b',
    });
    expect(projectTreeMove(entries, flat, 'folder:a', 'folder:b', 40, false)).toBeNull();
    expect(
      projectTreeMove(entries, flat, 'note:x', ungroupedId, 0, false)?.move.parentId,
    ).toBeNull();
  });
});
