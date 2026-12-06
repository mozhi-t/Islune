import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import {
  Button,
  Checkbox,
  Dialog,
  DialogFooter,
  DialogHost,
  Field,
  FloatingMenu,
  FloatingMenuItem,
  SearchField,
  Slider,
  Switch,
  SegmentedControl,
  Input,
  IconButton,
  Select,
  Textarea,
  Toast,
  ToastProvider,
  confirmDialog,
} from '../../../packages/ui/src/index';
import '../../../packages/ui/src/styles.css';

function Fixture() {
  const [open, setOpen] = useState(false);
  const [nested, setNested] = useState(false);
  const [menu, setMenu] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [checked, setChecked] = useState(false);
  const [value, setValue] = useState(4);
  const [committed, setCommitted] = useState(4);
  const [tab, setTab] = useState('directory');
  const [currency, setCurrency] = useState('CNY');
  const [result, setResult] = useState('等待操作');
  const [notice, setNotice] = useState(false);
  return (
    <main style={{ padding: 24, display: 'grid', gap: 20, maxWidth: 600 }}>
      <h1>HeroUI 兼容验证</h1>
      <SearchField aria-label="独立搜索">
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input placeholder="搜索记录" />
          <SearchField.ClearButton aria-label="清空搜索" />
        </SearchField.Group>
      </SearchField>
      <IconButton aria-label="圆形操作">+</IconButton>
      <Button variant="outline" onClick={() => setOpen(true)}>
        打开表单
      </Button>
      <Field label="提醒开关">
        <Switch checked={enabled} onChange={(e) => setEnabled(e.currentTarget.checked)} />
      </Field>
      <Field label="同意条款">
        <Checkbox checked={checked} onChange={(e) => setChecked(e.currentTarget.checked)} />
      </Field>
      <Slider
        aria-label="强度"
        min={0}
        max={10}
        step={0.5}
        value={value}
        onChange={(e) => setValue(e.currentTarget.valueAsNumber)}
        onValueCommit={setCommitted}
      />
      <output aria-label="提交强度">{committed}</output>
      <SegmentedControl
        label="笔记视图"
        value={tab}
        onValueChange={setTab}
        options={[
          { value: 'directory', label: '目录' },
          { value: 'outline', label: '大纲' },
        ]}
      />
      <output aria-label="当前视图">{tab}</output>
      <Button
        onClick={(e) => {
          setAnchor(e.currentTarget);
          setMenu(!menu);
        }}
      >
        打开菜单
      </Button>
      <FloatingMenu open={menu} onOpenChange={setMenu} anchor={anchor} label="操作菜单">
        <FloatingMenuItem onSelect={() => setResult('菜单已执行')}>执行操作</FloatingMenuItem>
        <FloatingMenuItem disabled>不可用操作</FloatingMenuItem>
      </FloatingMenu>
      <Button
        onClick={() =>
          void confirmDialog({ title: '确认修改？' }).then((ok) =>
            setResult(ok ? '已确认' : '已取消'),
          )
        }
      >
        请求确认
      </Button>
      <Button onClick={() => setNotice(true)}>显示消息</Button>
      {notice && <Toast>操作成功</Toast>}
      <p role="status">{result}</p>
      <Dialog open={open} onOpenChange={setOpen} title="编辑记录">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            setResult(`${data.get('title')} / ${data.get('currency')}`);
            setOpen(false);
          }}
        >
          <Field label="名称">
            <Input autoFocus name="title" required />
          </Field>
          <Field label="币种">
            <Select
              name="currency"
              value={currency}
              onChange={(e) => setCurrency(e.currentTarget.value)}
            >
              <option value="CNY">人民币</option>
              <option value="USD">美元</option>
              <option value="EUR" disabled>
                欧元
              </option>
            </Select>
          </Field>
          <Field label="说明">
            <Textarea name="description" />
          </Field>
          <Button onClick={() => setNested(true)}>打开嵌套弹窗</Button>
          <Dialog open={nested} onOpenChange={setNested} title="嵌套弹窗">
            <p>只关闭最上层弹窗</p>
          </Dialog>
          <DialogFooter>
            <Button onClick={() => setOpen(false)}>取消</Button>
            <Button variant="primary" type="submit">
              保存记录
            </Button>
          </DialogFooter>
        </form>
      </Dialog>
      <DialogHost />
      <ToastProvider />
    </main>
  );
}
const container = document.getElementById('root')! as HTMLElement & { fixtureRoot?: Root };
container.fixtureRoot ??= createRoot(container);
container.fixtureRoot.render(<Fixture />);
