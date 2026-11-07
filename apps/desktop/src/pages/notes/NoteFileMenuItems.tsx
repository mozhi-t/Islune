import { FloatingMenuItem } from '@islune/ui';
import { Download, FolderInput, Pencil, Star } from 'lucide-react';
import { number, type Row } from '../../services/core';

export function NoteFileMenuItems({
  note,
  onRename,
  onFavorite,
  onMove,
  onExport,
}: {
  note: Row;
  onRename: () => void;
  onFavorite: () => void;
  onMove: () => void;
  onExport: () => void;
}) {
  return (
    <>
      <FloatingMenuItem disabled={!!number(note, 'locked')} onSelect={onRename}>
        <Pencil size={16} />
        重命名笔记
      </FloatingMenuItem>
      <FloatingMenuItem onSelect={onFavorite}>
        <Star size={16} />
        {number(note, 'favorite') ? '取消收藏' : '收藏笔记'}
      </FloatingMenuItem>
      <FloatingMenuItem onSelect={onExport}>
        <Download size={16} />
        导出为 Markdown
      </FloatingMenuItem>
      <FloatingMenuItem onSelect={onMove}>
        <FolderInput size={16} />
        移动到分组…
      </FloatingMenuItem>
    </>
  );
}
