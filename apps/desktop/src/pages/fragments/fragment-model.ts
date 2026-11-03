import type { JSONContent } from '@tiptap/react';
import type { Row } from '../../services/core';

export const fragmentPlugin = 'official.fragments';
export const fragmentTrashRetentionDays = 30;
export function fragmentTrashCountdown(
  deletedAt: string,
  now: number,
  retentionDays = fragmentTrashRetentionDays,
) {
  const expires = Date.parse(deletedAt) + retentionDays * 86_400_000;
  if (!Number.isFinite(expires)) return { label: '删除时间未知', expiresAt: null, urgent: false };
  const remaining = expires - now;
  const label =
    remaining <= 0
      ? '已到期，等待清理'
      : remaining >= 86_400_000
        ? `剩余 ${Math.ceil(remaining / 86_400_000)} 天`
        : remaining >= 3_600_000
          ? `剩余 ${Math.ceil(remaining / 3_600_000)} 小时`
          : `剩余 ${Math.ceil(remaining / 60_000)} 分钟`;
  return { label, expiresAt: new Date(expires).toISOString(), urgent: remaining < 86_400_000 };
}
export interface FragmentDocument {
  format: 'islune.fragment';
  version: 1;
  doc: JSONContent;
}
export interface FragmentTag {
  id: string;
  name: string;
  path: string;
  parentId: string | null;
  count: number;
}
export interface FragmentDraft {
  document: FragmentDocument;
  attachmentIds: string[];
  baseVersion?: number;
}
export const emptyDocument = (): FragmentDocument => ({
  format: 'islune.fragment',
  version: 1,
  doc: { type: 'doc', content: [{ type: 'paragraph' }] },
});
export const hashtagPattern =
  /(^|[\s，。！？、；：()（）\[\]【】])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)(?![\p{L}\p{N}_/\-])/gu;

/** Convert text tokens while retaining surrounding marks and block structure. */
export function normalizeFragment(doc: JSONContent): FragmentDocument {
  function visit(node: JSONContent): JSONContent {
    if (!node.content) return { ...node };
    return {
      ...node,
      content: normalizeChildren(node.content),
    };
  }
  function normalizeChildren(children: JSONContent[]): JSONContent[] {
    const result: JSONContent[] = [];
    for (let i = 0; i < children.length;) {
      const first = i;
      const runs: JSONContent[] = [];
      while (
        i < children.length &&
        children[i].type === 'text' &&
        !children[i].marks?.some((m) => m.type === 'link')
      )
        runs.push(children[i++]);
      if (!runs.length) {
        result.push(visit(children[i++]));
        continue;
      }
      const value = runs.map((run) => run.text ?? '').join('');
      const prefix = first > 0 && children[first - 1].type !== 'hardBreak' ? '\ufffc' : '';
      const slice = (from: number, to: number) => {
        let offset = 0;
        for (const run of runs) {
          const end = offset + (run.text?.length ?? 0);
          const text = (run.text ?? '').slice(
            Math.max(0, from - offset),
            Math.min(end - offset, to - offset),
          );
          if (end > from && offset < to && text) result.push({ ...run, text });
          offset = end;
        }
      };
      let offset = 0;
      for (const match of (prefix + value).matchAll(hashtagPattern)) {
        const start = match.index! + match[1].length - prefix.length;
        slice(offset, start);
        result.push({ type: 'fragmentTag', attrs: { path: match[2] } });
        offset = start + match[2].length + 1;
      }
      slice(offset, value.length);
    }
    return result;
  }
  return { format: 'islune.fragment', version: 1, doc: visit(doc) };
}
export function readFragment(row?: Row): FragmentDocument {
  if (row?.document && (row.document as FragmentDocument).format === 'islune.fragment')
    return row.document as FragmentDocument;
  const result = normalizeFragment({
    type: 'doc',
    content: String(row?.content ?? '')
      .split('\n')
      .map((text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })),
  });
  const present = new Set(fragmentTags(result.doc));
  const extra = (Array.isArray(row?.tags) ? row.tags : [])
    .map(String)
    .filter((path) => !present.has(path));
  if (extra.length)
    result.doc.content!.push({
      type: 'paragraph',
      content: extra.flatMap((path) => [
        { type: 'fragmentTag', attrs: { path } },
        { type: 'text', text: ' ' },
      ]),
    });
  return result;
}
export function fragmentTags(doc: JSONContent): string[] {
  return [
    ...new Set([
      ...(doc.type === 'fragmentTag' ? [String(doc.attrs?.path ?? '')] : []),
      ...(doc.content ?? []).flatMap(fragmentTags),
    ]),
  ];
}
export function fragmentText(node: JSONContent): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'fragmentTag') return `#${node.attrs?.path ?? ''}`;
  if (node.type === 'hardBreak') return '\n';
  return (node.content ?? [])
    .map(fragmentText)
    .join(
      ['doc', 'bulletList', 'orderedList', 'listItem', 'blockquote'].includes(node.type ?? '')
        ? '\n'
        : '',
    );
}
export function fragmentCharacterCount(doc: JSONContent) {
  return [
    ...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(fragmentText(doc)),
  ].filter((s) => s.segment.trim()).length;
}
