import { createRoot } from 'react-dom/client';
import { PluginUIProvider } from '@islune/plugin-sdk/ui';
import { Controls } from './Controls';
import { accents } from './values';
import './mobile.css';

function Page() {
  return (
    <main className="demo-page demo-mobile">
      <h1>组件测试</h1>
      <Controls>
        {({ name, enabled, level, accent }, fields, actions) => (
          <>
            <header aria-label="组件预览">
              <strong>{name || '未命名组件'}</strong>
              <span>
                {enabled ? accents[accent as keyof typeof accents] + ' · ' + level + '%' : '已停用'}
              </span>
            </header>
            {fields}
            <footer>{actions}</footer>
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
