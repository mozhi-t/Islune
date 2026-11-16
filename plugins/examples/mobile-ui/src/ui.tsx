import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Button,
  Dialog,
  DialogFooter,
  Field,
  Input,
  PluginUIProvider,
  Select,
  Slider,
  Surface,
  Switch,
  Toast,
  ToastViewport,
} from '@workspace/plugin-sdk/ui';
import { invokePlugin } from '@workspace/plugin-sdk/web';
import '@workspace/plugin-sdk/ui/styles.css';
import { accents, defaults } from './values';
import './ui.css';

function Page() {
  const [values, setValues] = useState(defaults);
  const [busy, setBusy] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [notice, setNotice] = useState<{ text: string; kind: 'success' | 'error' }>();

  async function load() {
    setBusy(true);
    try {
      setValues(await invokePlugin<typeof defaults>('load'));
      setLoaded(true);
    } catch (error) {
      setNotice({ text: String(error), kind: 'error' });
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      setValues(await invokePlugin<typeof defaults>('save', values));
      setNotice({ text: '已保存，主页组件会显示这些值。', kind: 'success' });
    } catch (error) {
      setNotice({ text: String(error), kind: 'error' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="demo-page">
      <header>
        <h1>组件测试</h1>
        <p>保存后，可将这些值显示在主页仪表盘。</p>
      </header>
      <form onSubmit={(event) => void save(event)}>
        <div className="demo-columns">
          <Surface className="demo-panel">
            <h2>显示</h2>
            <Field label="组件名称">
              <Input
                value={values.name}
                maxLength={60}
                onChange={(event) => setValues({ ...values, name: event.target.value })}
              />
            </Field>
            <Field label="配色">
              <Select
                value={values.accent}
                onChange={(event) => setValues({ ...values, accent: event.target.value })}
              >
                {Object.entries(accents).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
          </Surface>
          <Surface className="demo-panel">
            <h2>状态</h2>
            <label className="demo-switch">
              <span>启用组件</span>
              <Switch
                checked={values.enabled}
                onChange={(event) => setValues({ ...values, enabled: event.target.checked })}
              />
            </label>
            <Field label={`强度 ${values.level}`}>
              <Slider
                min={0}
                max={100}
                value={values.level}
                onChange={(event) => setValues({ ...values, level: event.target.valueAsNumber })}
              />
            </Field>
          </Surface>
        </div>
        <div className="demo-actions">
          {loaded ? (
            <Button variant="primary" type="submit" busy={busy}>
              保存
            </Button>
          ) : (
            <Button type="button" busy={busy} onClick={() => void load()}>
              重新读取
            </Button>
          )}
          <Button type="button" onClick={() => setDialog(true)}>
            恢复默认值
          </Button>
        </div>
      </form>
      <Dialog
        title="恢复默认值？"
        description="更改会在下次保存后生效。"
        open={dialog}
        onOpenChange={setDialog}
      >
        <DialogFooter>
          <Button onClick={() => setDialog(false)}>取消</Button>
          <Button
            variant="primary"
            onClick={() => {
              setValues(defaults);
              setDialog(false);
            }}
          >
            恢复
          </Button>
        </DialogFooter>
      </Dialog>
      <ToastViewport aria-live="polite">
        {notice && (
          <Toast kind={notice.kind} onClose={() => setNotice(undefined)}>
            {notice.text}
          </Toast>
        )}
      </ToastViewport>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <PluginUIProvider>
    <Page />
  </PluginUIProvider>,
);
