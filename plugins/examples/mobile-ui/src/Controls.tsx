import { useEffect, useState } from 'react';
import {
  Button,
  Dialog,
  DialogFooter,
  Field,
  Input,
  DeviceView,
  Select,
  Slider,
  Surface,
  Switch,
  notify,
} from '@islune/plugin-sdk/ui';
import { invokePlugin } from '@islune/plugin-sdk';
import '@islune/plugin-sdk/ui/styles.css';
import { accents, defaults } from './values';
import './ui.css';

// Both documents share the same commands and form state.
export function Controls({
  children,
}: {
  children: (
    values: typeof defaults,
    fields: React.ReactNode,
    actions: React.ReactNode,
  ) => React.ReactNode;
}) {
  const [values, setValues] = useState(defaults);
  const [busy, setBusy] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [dialog, setDialog] = useState(false);

  async function load() {
    setBusy(true);
    try {
      setValues(await invokePlugin<typeof defaults>('load'));
      setLoaded(true);
    } catch (error) {
      void notify(String(error), { kind: 'error', temporary: true }).catch(console.error);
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
      void notify('已保存，主页组件会显示这些值。', { kind: 'success', temporary: true }).catch(
        console.error,
      );
    } catch (error) {
      void notify(String(error), { kind: 'error', temporary: true }).catch(console.error);
    } finally {
      setBusy(false);
    }
  }

  const fields = (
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
  );
  const actions = (
    <div className="demo-actions">
      {loaded ? (
        <Button variant="primary" type="submit" busy={busy}>
          <DeviceView desktop="保存" mobile="保存到主页" />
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
  );
  return (
    <>
      <form onSubmit={(event) => void save(event)}>{children(values, fields, actions)}</form>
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
    </>
  );
}
