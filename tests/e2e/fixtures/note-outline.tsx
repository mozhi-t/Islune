import { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PluginUIProvider } from '@workspace/plugin-sdk/ui';
import '@workspace/plugin-sdk/ui/styles.css';
import { NoteOutline } from '../../../apps/desktop/src/pages/notes/NoteOutline';
import type { NoteDocument } from '../../../apps/desktop/src/pages/notes/note-format';

function Fixture() {
  const [note, setNote] = useState({ id: 'long', count: 3000 });
  Object.assign(window, {
    outlineFixture: { show: (id: string, count: number) => setNote({ id, count }) },
  });
  const document = useMemo<NoteDocument>(
    () => ({
      format: 'islune.note',
      blocks: Array.from({ length: note.count }, (_, index) => ({
        id: `heading-${index}`,
        revision: 1,
        type: 'heading',
        attrs: { level: index === 0 ? 1 : index % 5 === 0 ? 2 : 3 },
        inlines: [{ text: `第 ${index + 1} 个标题` }],
        children: [],
      })),
    }),
    [note.count],
  );
  return (
    <PluginUIProvider>
      <button type="button">大纲之前</button>
      <main className="notes-workspace" style={{ display: 'flex', height: 800, width: 1000 }}>
        <aside style={{ display: 'flex', flexDirection: 'column', width: 270 }}>
          <NoteOutline document={document} documentId={note.id} />
        </aside>
        <section className="notes-main" style={{ overflow: 'auto', flex: 1 }}>
          <div className="notes-editor">
            <div className="tiptap">
              {document.blocks.map((block) => (
                <h3 key={block.id} data-block-id={block.id} style={{ height: 100, margin: 0 }}>
                  {block.inlines[0].text}
                </h3>
              ))}
            </div>
          </div>
        </section>
      </main>
      <button type="button">大纲之后</button>
    </PluginUIProvider>
  );
}

createRoot(document.getElementById('root')!).render(<Fixture />);
