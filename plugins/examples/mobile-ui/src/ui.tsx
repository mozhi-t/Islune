import { createRoot } from 'react-dom/client';
import { PluginUIProvider } from '@islune/plugin-sdk/ui';
import { Controls } from './Controls';

function Page() {
  return (
    <main className="demo-page">
      <header>
        <h1>组件测试</h1>
        <p>保存后，可将这些值显示在主页仪表盘。</p>
      </header>
      <Controls>
        {(_, fields, actions) => (
          <>
            {fields}
            {actions}
          </>
        )}
      </Controls>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <PluginUIProvider>
    <Page />
  </PluginUIProvider>,
);
