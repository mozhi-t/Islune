import { createRoot } from 'react-dom/client';
import { useEditor, EditorContent, StarterKit } from '@workspace/plugin-sdk/ui/editor';
import { ResponsiveContainer, BarChart, Bar, XAxis } from '@workspace/plugin-sdk/ui/charts';
import { GridLayout } from '@workspace/plugin-sdk/ui/grid';
import { Excalidraw } from '@workspace/plugin-sdk/ui/whiteboard';
import { Plus } from '@workspace/plugin-sdk/ui/icons';
import { PluginUIProvider } from '@workspace/plugin-sdk/ui';
import '@workspace/plugin-sdk/ui/styles.css';
import '@workspace/plugin-sdk/ui/grid/styles.css';
import '@workspace/plugin-sdk/ui/whiteboard/styles.css';

function Preview() {
  const editor = useEditor({ extensions: [StarterKit], content: '<p>共享编辑器</p>' });
  return (
    <main style={{ maxWidth: 720, margin: '24px auto', padding: 20 }}>
      <h1>
        <Plus size={20} /> 完整视图库验证
      </h1>
      <section aria-label="共享富文本编辑器">
        <EditorContent editor={editor} />
      </section>
      <section aria-label="共享图表">
        <ResponsiveContainer width="100%" height={140}>
          <BarChart
            data={[
              { name: 'A', value: 2 },
              { name: 'B', value: 5 },
            ]}
          >
            <XAxis dataKey="name" />
            <Bar dataKey="value" fill="var(--accent)" isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </section>
      <section aria-label="共享网格">
        <GridLayout
          width={640}
          layout={[{ i: 'a', x: 0, y: 0, w: 2, h: 1 }]}
          gridConfig={{ cols: 4, rowHeight: 48 }}
          dragConfig={{ enabled: false }}
          resizeConfig={{ enabled: false }}
        >
          <div key="a">可复用网格项</div>
        </GridLayout>
      </section>
      <section aria-label="共享白板" style={{ height: 300 }}>
        <Excalidraw
          langCode="zh-CN"
          initialData={{ appState: { viewBackgroundColor: '#fff' } }}
          viewModeEnabled
          zenModeEnabled
        />
      </section>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <PluginUIProvider>
    <Preview />
  </PluginUIProvider>,
);
