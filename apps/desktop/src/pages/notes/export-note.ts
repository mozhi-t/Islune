import { Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { TableKit } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { Markdown } from '@tiptap/markdown';
import { TextStyle, Color } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import { NoteSuperscript, NoteSubscript } from './NoteScriptMarks';
import { save } from '@tauri-apps/plugin-dialog';
import { call, db, text } from '../../services/core';
import { flushAll } from '../../services/autosave';
import { attachmentSource, extractAttachmentIds } from './attachments';
import { noteToEditor } from './note-format';

export async function exportMarkdownNote(id: string) {
  await flushAll();
  const [note] = await db.select('official.notes', 'documents', {
    where: { id },
    includeDeleted: true,
  });
  if (!note) throw new Error('笔记已不存在');
  const title = text(note, 'title') || '未命名笔记';
  const path = await save({
    defaultPath: `${title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')}.md`,
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  });
  if (!path) return false;
  const content = noteToEditor(note.content, id);
  const visit = (node: typeof content) => {
    if (node.type === 'image' && node.attrs?.attachmentId)
      node.attrs.src = attachmentSource(node.attrs.attachmentId);
    node.content?.forEach(visit);
  };
  visit(content);
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: [
      StarterKit,
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      NoteSuperscript,
      NoteSubscript,
      Image,
      TableKit,
      TaskList,
      TaskItem.configure({ nested: true }),
      Markdown,
    ],
    content,
    editable: false,
  });
  try {
    await call('note_export', {
      path,
      content: `# ${title}\n\n${editor.getMarkdown()}`,
      attachmentIds: extractAttachmentIds(note.content),
    });
  } finally {
    editor.destroy();
  }
  return true;
}
