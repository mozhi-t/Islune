import { FloatingMenuItem } from '@islune/ui';
import { RotateCcw, Trash2 } from 'lucide-react';
import type { NoteTrashOperation } from './note-trash';

export function NoteTrashMenuItems({
  trash,
  onAction,
}: {
  trash: boolean;
  onAction: (operation: NoteTrashOperation) => void;
}) {
  return (
    <>
      {trash && (
        <FloatingMenuItem onSelect={() => onAction('restore')}>
          <RotateCcw size={16} />
          恢复笔记
        </FloatingMenuItem>
      )}
      <FloatingMenuItem
        className="notes-menu-danger"
        onSelect={() => onAction(trash ? 'purge' : 'delete')}
      >
        <Trash2 size={16} />
        {trash ? '永久删除' : '移入回收站'}
      </FloatingMenuItem>
    </>
  );
}
