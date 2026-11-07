import { number, text, type Row } from '../../services/core';

export const ungroupedId = '__ungrouped';
export const noteTreeIndent = 18;
export const noteTreeRowHeight = 28;
export type TreeKind = 'folder' | 'note' | 'ungrouped';
export interface TreeEntry {
  key: string;
  id: string;
  kind: TreeKind;
  parent: string | null;
  depth: number;
  name: string;
  row?: Row;
}
export interface NoteMove {
  kind: 'folder' | 'note';
  id: string;
  parentId: string | null;
  before: { kind: 'folder' | 'note'; id: string } | null;
}
export interface TreeProjection {
  move: NoteMove;
  depth: number;
  slot: string;
  parentName: string;
}
export function treeEntries(folders: Row[], notes: Row[]): TreeEntry[] {
  const ids = new Set(folders.map((row) => row.id));
  return [
    ...folders.map((row): TreeEntry => ({
      key: `folder:${row.id}`,
      id: row.id,
      kind: 'folder',
      parent: ids.has(text(row, 'parent_id')) ? text(row, 'parent_id') : null,
      depth: 0,
      name: text(row, 'name'),
      row,
    })),
    ...notes.map((row): TreeEntry => ({
      key: `note:${row.id}`,
      id: row.id,
      kind: 'note',
      parent: ids.has(text(row, 'folder_id')) ? text(row, 'folder_id') : ungroupedId,
      depth: 0,
      name: text(row, 'title') || '未命名笔记',
      row,
    })),
    {
      key: ungroupedId,
      id: ungroupedId,
      kind: 'ungrouped',
      parent: null,
      depth: 0,
      name: '未分组',
    },
  ];
}
export function sortTreeEntries(entries: TreeEntry[]) {
  return [...entries].sort((a, b) => {
    if (a.kind === 'ungrouped' || b.kind === 'ungrouped')
      return a.kind === b.kind ? 0 : a.kind === 'ungrouped' ? 1 : -1;
    return (
      number(a.row!, 'sort_order') - number(b.row!, 'sort_order') ||
      (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) ||
      compare(text(a.row!, 'created_at'), text(b.row!, 'created_at')) ||
      compare(a.id, b.id)
    );
  });
}
function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
export function flattenTree(
  entries: TreeEntry[],
  expanded: ReadonlySet<string>,
  visibleNotes?: Set<string>,
): TreeEntry[] {
  const children = new Map<string | null, TreeEntry[]>();
  for (const entry of entries) {
    const siblings = children.get(entry.parent);
    if (siblings) siblings.push(entry);
    else children.set(entry.parent, [entry]);
  }
  const seen = new Set<string>();
  const stack = sortTreeEntries(children.get(null) ?? [])
    .reverse()
    .map((entry) => ({ entry, depth: 0 }));
  const result: TreeEntry[] = [];
  while (stack.length) {
    const { entry, depth } = stack.pop()!;
    if (
      seen.has(entry.key) ||
      (entry.kind === 'note' && visibleNotes && !visibleNotes.has(entry.id))
    )
      continue;
    seen.add(entry.key);
    result.push({ ...entry, depth });
    if (entry.kind !== 'note' && expanded.has(entry.id))
      for (const child of sortTreeEntries(children.get(entry.id) ?? []).reverse())
        stack.push({ entry: child, depth: depth + 1 });
  }
  return result;
}
export function descendantIds(entries: TreeEntry[], id: string): Set<string> {
  const result = new Set<string>();
  const queue = [id];
  while (queue.length) {
    const parent = queue.pop()!;
    for (const entry of entries)
      if (entry.parent === parent && !result.has(entry.id)) {
        result.add(entry.id);
        if (entry.kind === 'folder') queue.push(entry.id);
      }
  }
  return result;
}
export function projectTreeMove(
  entries: TreeEntry[],
  visible: TreeEntry[],
  activeKey: string,
  overKey: string,
  offsetX: number,
  after: boolean,
): TreeProjection | null {
  const active = visible.find((entry) => entry.key === activeKey);
  let target = visible.find((entry) => entry.key === overKey);
  if (!active || !target || active.kind === 'ungrouped' || active.key === target.key) return null;
  const forbidden =
    active.kind === 'folder' ? descendantIds(entries, active.id) : new Set<string>();
  if (forbidden.has(target.id)) return null;
  const desired = Math.max(0, active.depth + Math.round(offsetX / noteTreeIndent));
  let parent: string | null;
  let before: TreeEntry | undefined;
  let slot: string;
  let depth: number;
  if (
    target.kind !== 'note' &&
    (desired > target.depth || (target.kind === 'ungrouped' && active.kind === 'note'))
  ) {
    parent = target.id;
    depth = target.depth + 1;
    before = sortTreeEntries(
      entries.filter((entry) => entry.parent === parent && entry.key !== active.key),
    )[0];
    slot = `after:${target.key}`;
  } else {
    while (target.depth > desired && target.parent) {
      const ancestor = visible.find(
        (entry) => entry.id === target!.parent && entry.kind !== 'note',
      );
      if (!ancestor) break;
      target = ancestor;
    }
    parent = target.parent;
    depth = target.depth;
    const siblings = sortTreeEntries(
      entries.filter(
        (entry) =>
          entry.parent === parent && entry.key !== active.key && entry.kind !== 'ungrouped',
      ),
    );
    before = after
      ? siblings[siblings.findIndex((entry) => entry.key === target!.key) + 1]
      : target.kind === 'ungrouped'
        ? undefined
        : target;
    if (before) slot = `before:${before.key}`;
    else {
      const last =
        visible
          .filter(
            (entry) =>
              entry.key === target!.key || descendantIds(entries, target!.id).has(entry.id),
          )
          .at(-1) ?? target;
      slot = `after:${last.key}`;
    }
  }
  if (
    active.kind === 'folder' &&
    (parent === ungroupedId || parent === active.id || (parent && forbidden.has(parent)))
  )
    return null;
  if (active.kind === 'note' && !parent) {
    parent = ungroupedId;
    depth = 1;
    before = undefined;
    const members = visible.filter((entry) => entry.parent === ungroupedId);
    slot = `after:${members.at(-1)?.key ?? ungroupedId}`;
  }
  if (active.kind === 'folder' && target.kind === 'ungrouped') {
    parent = null;
    depth = 0;
    before = undefined;
    slot = `before:${ungroupedId}`;
  }
  const parentEntry = entries.find((entry) => entry.id === parent && entry.kind !== 'note');
  return {
    move: {
      kind: active.kind,
      id: active.id,
      parentId: parent === ungroupedId ? null : parent,
      before: before && before.kind !== 'ungrouped' ? { kind: before.kind, id: before.id } : null,
    },
    depth,
    slot,
    parentName: parentEntry?.name ?? '根级',
  };
}
