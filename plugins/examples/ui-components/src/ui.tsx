import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Info } from '@workspace/plugin-sdk/ui/icons';
import {
  Badge,
  Button,
  confirmDialog,
  Dialog,
  DialogFooter,
  Empty,
  Field,
  SettingRow,
  SettingGroup,
  Toggle,
  Select,
  Textarea,
  FilterTabs,
  DataTable,
  Progress,
  Chart,
  VirtualList,
  PageHeader,
  QueryError,
  GlassSlider,
  GlassIconButton,
  GlassSurface,
  GlassSwitch,
  Input,
  LiquidButton,
  LiquidGlassGroup,
  PluginUIProvider,
  FloatingMenu,
  FloatingMenuItem,
  FloatingMenuSeparator,
} from '@workspace/plugin-sdk/ui';
import '@workspace/plugin-sdk/ui/styles.css';
import { invokePlugin } from '@workspace/plugin-sdk/web';
import './ui.css';

function Page() {
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [value, setValue] = useState(50);
  const [name, setName] = useState('我的插件');
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('可混用官方组件和自定义界面');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState('list');
  const [showError, setShowError] = useState(false);
  async function save() {
    setBusy(true);
    try {
      const result = await invokePlugin<{ message: string }>('save', { name, enabled, value });
      setMessage(result.message);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="ui-example">
      <h1>共享 UI 示例</h1>
      <p role="status">{message}</p>
      <GlassSurface>
        <div className="ui-example-fields">
          <Field label="插件名称">
            <Input value={name} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label="启用提醒">
            <GlassSwitch checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          </Field>
          <Field label={`强度 ${value}`}>
            <GlassSlider
              value={value}
              min={0}
              max={100}
              onChange={(event) => setValue(event.target.valueAsNumber)}
            />
          </Field>
        </div>
      </GlassSurface>
      <div className="ui-example-actions">
        <Button variant="primary" busy={busy} onClick={() => void save()}>
          保存到插件
        </Button>
        <Button onClick={() => setOpen(true)}>打开弹窗</Button>
        <Button
          onClick={async () => {
            if (await confirmDialog({ title: '恢复默认值？', description: '将强度恢复为 50。' }))
              setValue(50);
          }}
        >
          恢复默认值
        </Button>
        <Badge>官方组件</Badge>
        <GlassIconButton aria-label="圆形组件说明" onClick={() => setOpen(true)}>
          <Info />
        </GlassIconButton>
      </div>
      <LiquidGlassGroup>
        <LiquidButton onClick={() => setOpen(true)} label="查看说明">
          组件说明
        </LiquidButton>
      </LiquidGlassGroup>
      <Field label="自定义编辑器" hint="这里也可以替换成第三方组件库的编辑器。">
        <Textarea
          className="ui-example-editor"
          placeholder="在这里使用自己的 HTML、CSS 或其他组件库"
        />
      </Field>
      <details>
        <summary>更多共享组件</summary>
        <PageHeader title="通用呈现组件" />
        <SettingGroup title="共享设置组">
          <SettingRow title="共享设置行" description="标签自动关联到开关。">
            <Toggle checked={enabled} onChange={setEnabled} />
          </SettingRow>
        </SettingGroup>
        <Field label="查看方式">
          <Select value={mode} onChange={(event) => setMode(event.target.value)}>
            <option value="list">列表</option>
            <option value="table">表格</option>
          </Select>
        </Field>
        <FilterTabs>
          <button
            type="button"
            className={mode === 'list' ? 'active' : ''}
            onClick={() => setMode('list')}
          >
            列表视图
          </button>
          <button
            type="button"
            className={mode === 'table' ? 'active' : ''}
            onClick={() => setMode('table')}
          >
            表格视图
          </button>
        </FilterTabs>
        {mode === 'table' ? (
          <DataTable>
            <thead>
              <tr>
                <th>组件</th>
                <th>来源</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>表格</td>
                <td>主程序共享样式</td>
              </tr>
            </tbody>
          </DataTable>
        ) : (
          <div style={{ height: 240 }}>
            <VirtualList
              label="共享列表示例"
              rowHeight={48}
              items={Array.from({ length: 30 }, (_, index) => ({
                id: String(index),
                title: `记录 ${index + 1}`,
              }))}
              render={(item) => <p>{item.title}</p>}
            />
          </div>
        )}
        <Progress label="示例进度" value={value} />
        <Chart labels={['一', '二', '三']} values={[2, 5, 3]} />
        <Button onClick={() => setShowError(true)}>查看错误状态</Button>
        <QueryError
          error={showError ? new Error('这是可重试的错误状态示例') : null}
          retry={() => setShowError(false)}
        />
      </details>
      <Button onClick={(event) => setMenuAnchor(event.currentTarget)}>打开玻璃悬浮菜单</Button>
      <FloatingMenu
        open={!!menuAnchor}
        onOpenChange={(value) => {
          if (!value) setMenuAnchor(null);
        }}
        anchor={menuAnchor}
        label="插件示例菜单"
      >
        <FloatingMenuItem onSelect={() => setMessage('已执行插件自定义操作')}>
          执行自定义操作
        </FloatingMenuItem>
        <FloatingMenuSeparator />
        <FloatingMenuItem
          checked={enabled}
          closeOnSelect={false}
          onSelect={() => setEnabled((value) => !value)}
        >
          切换提醒
        </FloatingMenuItem>
      </FloatingMenu>
      <Dialog open={open} onOpenChange={setOpen} title="插件共享组件">
        <Empty
          title="开始编写你的插件"
          description="按钮、输入、玻璃控件和弹窗与主程序使用同一份实现。"
        />
        <DialogFooter>
          <Button variant="primary" onClick={() => setOpen(false)}>
            知道了
          </Button>
        </DialogFooter>
      </Dialog>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(
  <PluginUIProvider>
    <Page />
  </PluginUIProvider>,
);
