import { useId, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Dialog,
  DialogFooter,
  FloatingMenu,
  FloatingMenuSeparator,
  Input,
  Select,
} from '@islune/ui';
import { db, number, text, type Row } from '../../services/core';
import { flushAll } from '../../services/autosave';
import { useAppStore } from '../../stores/app';
import { exportMarkdownNote } from './export-note';
import { NoteFileMenuItems } from './NoteFileMenuItems';
import { NoteTrashMenuItems } from './NoteTrashMenuItems';
import { changeNoteTrash } from './note-trash';

export function NoteLibraryMenu({
  note,
  anchor,
  onClose,
  folders,
  trash,
}: {
  note?: Row;
  anchor: HTMLElement | null;
  onClose: () => void;
  folders: Row[];
  trash: boolean;
}) {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const formId = useId();
  const [edit, setEdit] = useState<{ kind: 'rename' | 'move'; note: Row; value: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const refresh = () => client.invalidateQueries({ queryKey: ['records', 'official.notes'] });
  const run = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      notify((error as Error).message, 'error');
    }
  };
  async function save() {
    if (!edit || busy || (edit.kind === 'rename' && !edit.value.trim())) return;
    setBusy(true);
    try {
      await run(async () => {
        await flushAll();
        if (edit.kind === 'rename') {
          await db.update(
            'official.notes',
            'documents',
            edit.note.id,
            { title: edit.value.trim() },
            number(edit.note, 'version'),
          );
        } else {
          await db.reorderNotes({ kind: 'note', id: edit.note.id, parentId: edit.value || null });
        }
        setEdit(null);
        await refresh();
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <FloatingMenu
        open={!!note && !!anchor}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        anchor={anchor}
        label="笔记操作"
        placement="bottom-end"
      >
        {note && (
          <>
            {!trash && (
              <>
                <NoteFileMenuItems
                  note={note}
                  onRename={() => setEdit({ kind: 'rename', note, value: text(note, 'title') })}
                  onMove={() => {
                    const parent = text(note, 'folder_id');
                    setEdit({
                      kind: 'move',
                      note,
                      value: folders.some((folder) => folder.id === parent) ? parent : '',
                    });
                  }}
                  onFavorite={() =>
                    void run(async () => {
                      await flushAll();
                      await db.update('official.notes', 'documents', note.id, {
                        favorite: number(note, 'favorite') ? 0 : 1,
                      });
                      await refresh();
                    })
                  }
                  onExport={() =>
                    void run(async () => {
                      if (await exportMarkdownNote(note.id)) notify('笔记和图片附件已导出');
                    })
                  }
                />
                <FloatingMenuSeparator />
              </>
            )}
            <NoteTrashMenuItems
              trash={trash}
              onAction={(operation) => void run(() => changeNoteTrash(client, note.id, operation))}
            />
          </>
        )}
      </FloatingMenu>
      <Dialog
        open={!!edit}
        onOpenChange={(open) => {
          if (!open && !busy) setEdit(null);
        }}
        title={edit?.kind === 'rename' ? '重命名笔记' : '移动到分组'}
      >
        <form
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {edit?.kind === 'rename' ? (
            <Input
              autoFocus
              aria-label="笔记名称"
              value={edit.value}
              disabled={busy}
              onChange={(event) => setEdit({ ...edit, value: event.target.value })}
            />
          ) : (
            edit && (
              <Select
                aria-label="目标分组"
                value={edit.value}
                disabled={busy}
                onChange={(event) => setEdit({ ...edit, value: event.target.value })}
              >
                <option value="">未分组</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {text(folder, 'name')}
                  </option>
                ))}
              </Select>
            )
          )}
        </form>
        <DialogFooter>
          <Button disabled={busy} onClick={() => setEdit(null)}>
            取消
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={busy || (edit?.kind === 'rename' && !edit.value.trim())}
          >
            {edit?.kind === 'rename' ? '保存名称' : '移动'}
          </Button>
        </DialogFooter>
      </Dialog>
    </>
  );
}
