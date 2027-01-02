import {
  Component,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import { NumberStepper } from './NumberStepper';
import { RotateCcw } from 'lucide-react';
import {
  Badge,
  Text,
  Icon,
  Card,
  List,
  Layout,
  Chart,
  Progress,
  Select,
  Checkbox,
  Button,
  Dialog,
  DialogFooter,
  Empty,
  Field,
  Slider,
  IconButton,
  PageLoading,
  Surface,
  Switch,
  Input,
  ActionButton,
  ActionGroup,
  FloatingMenu,
  FloatingMenuItem,
  FloatingMenuSeparator,
} from '@islune/ui';
import type { Json, UiNode } from '@islune/plugin-protocol';
import { call } from '../services/core';
import './DeclarativePlugin.css';

type UiAction = NonNullable<UiNode['action']>;
type EventValues = Record<string, Json>;
type ActionHandler = (action: UiAction, event?: EventValues) => void;
const WidgetContext = createContext<{
  heading?: string;
  busy: boolean;
  values: EventValues;
  change: (id: string, value: Json) => void;
}>({ busy: false, values: {}, change: () => {} });
const allowedProps: Record<string, string[]> = {
  FloatingMenu: ['open', 'anchorId', 'label', 'placement', 'layout'],
  FloatingMenuItem: ['text', 'label', 'disabled', 'checked', 'closeOnSelect'],
  FloatingMenuSeparator: [],
  Text: ['text', 'variant', 'muted'],
  Icon: ['name', 'label'],
  Button: ['text', 'variant', 'disabled'],
  Badge: ['text', 'tone'],
  Card: ['title', 'description'],
  List: ['emptyText'],
  Progress: ['value', 'max', 'label'],
  Input: ['label', 'value', 'placeholder', 'inputType', 'min', 'max', 'step'],
  Select: ['label', 'value', 'options'],
  Checkbox: ['label', 'checked'],
  Chart: ['labels', 'values', 'chartType'],
  Layout: ['direction', 'gap', 'align'],
  Field: ['label', 'hint'],
  Empty: ['title', 'description'],
  Surface: [],
  ActionGroup: [],
  ActionButton: ['text', 'label'],
  Switch: ['label', 'checked', 'disabled'],
  IconButton: ['text', 'label', 'variant', 'disabled'],
  Slider: ['label', 'value', 'min', 'max', 'step', 'disabled'],
  Dialog: ['open', 'title', 'description', 'size'],
  DialogFooter: [],
};
const string = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback);
const finite = (value: unknown, fallback = 0) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const isRecord = (value: unknown): value is Record<string, Json> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function validateNode(value: unknown, depth = 0, budget = { left: 512 }): asserts value is UiNode {
  if (depth > 16 || --budget.left < 0 || !isRecord(value))
    throw new Error('插件返回的界面结构无效。');
  if (
    Object.keys(value).some((key) => !['type', 'id', 'props', 'children', 'action'].includes(key))
  )
    throw new Error('插件界面包含不支持的属性。');
  const type = string(value.type);
  if (!Object.hasOwn(allowedProps, type)) throw new Error('插件使用了未支持的组件。');
  if (value.id !== undefined && (typeof value.id !== 'string' || value.id.length > 128))
    throw new Error('插件组件标识无效。');
  if (value.props !== undefined) {
    if (!isRecord(value.props)) throw new Error('插件组件属性无效。');
    if (
      type === 'Input' &&
      [value.props.min, value.props.max, value.props.step].some((item) => item !== undefined) &&
      (value.props.inputType !== 'number' ||
        (typeof value.props.min === 'number' &&
          typeof value.props.max === 'number' &&
          value.props.min > value.props.max))
    ) {
      throw new Error('插件数值输入范围无效。');
    }
    for (const [key, prop] of Object.entries(value.props)) {
      if (
        !allowedProps[type].includes(key) ||
        JSON.stringify(prop).length > 8192 ||
        !validProp(type, key, prop)
      )
        throw new Error('插件组件属性不符合要求。');
    }
  }
  if (value.action !== undefined) {
    if (
      !isRecord(value.action) ||
      Object.keys(value.action).some((key) => !['entrypoint', 'payload'].includes(key)) ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(string(value.action.entrypoint))
    )
      throw new Error('插件组件事件无效。');
  }
  if (value.children !== undefined) {
    if (!Array.isArray(value.children)) throw new Error('插件组件子项无效。');
    value.children.forEach((child) => validateNode(child, depth + 1, budget));
  }
}
function validProp(type: string, key: string, value: Json): boolean {
  if (['muted', 'disabled', 'checked', 'open', 'closeOnSelect'].includes(key))
    return typeof value === 'boolean';
  if (type === 'Slider' && ['value', 'min', 'max', 'step'].includes(key))
    return (
      (key === 'step' && value === 'any') ||
      (typeof value === 'number' && Number.isFinite(value) && (key !== 'step' || value > 0))
    );
  if (type === 'Input' && ['min', 'max', 'step'].includes(key))
    return typeof value === 'number' && Number.isFinite(value) && (key !== 'step' || value > 0);
  if (key === 'value' && type === 'Progress')
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  if (key === 'max') return typeof value === 'number' && Number.isFinite(value) && value > 0;
  if (key === 'gap')
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 48;
  if (key === 'values')
    return (
      Array.isArray(value) &&
      value.length <= 256 &&
      value.every((item) => typeof item === 'number' && Number.isFinite(item))
    );
  if (key === 'labels')
    return (
      Array.isArray(value) &&
      value.length <= 256 &&
      value.every((item) => typeof item === 'string' && item.length <= 200)
    );
  if (key === 'options')
    return (
      Array.isArray(value) &&
      value.length <= 100 &&
      value.every(
        (item) =>
          isRecord(item) &&
          Object.keys(item).length === 2 &&
          typeof item.label === 'string' &&
          item.label.length <= 200 &&
          typeof item.value === 'string' &&
          item.value.length <= 200,
      )
    );
  const enums: Record<string, string[]> = {
    placement: [
      'top',
      'top-start',
      'top-end',
      'bottom',
      'bottom-start',
      'bottom-end',
      'left',
      'right',
    ],
    layout: ['list', 'toolbar'],
    direction: ['row', 'column'],
    align: ['start', 'center', 'end', 'stretch'],
    chartType: ['bar', 'line', 'donut'],
    inputType: ['text', 'number', 'search'],
    tone: ['neutral', 'blue', 'green', 'orange', 'red'],
    size: ['default', 'compact'],
  };
  if (key === 'variant')
    return (
      type === 'Text'
        ? ['body', 'caption', 'heading', 'display']
        : ['primary', 'secondary', 'default', 'ghost', 'danger']
    ).includes(string(value));
  if (enums[key]) return enums[key].includes(string(value));
  return typeof value === 'string';
}

class PluginBoundary extends Component<
  { children: ReactNode; reset: () => void },
  { error: string | null }
> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.warn('Plugin widget render failed', error, info.componentStack);
  }
  render() {
    return this.state.error ? (
      <WidgetError
        message={this.state.error}
        retry={() => {
          this.setState({ error: null });
          this.props.reset();
        }}
      />
    ) : (
      this.props.children
    );
  }
}
function WidgetError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="plugin-ui-error" role="status">
      <strong>这个组件暂时无法显示</strong>
      <p>{message}</p>
      <Button variant="ghost" onClick={retry}>
        <RotateCcw size={13} />
        重试
      </Button>
    </div>
  );
}

export function PluginWidget({
  pluginId,
  entrypoint = 'render',
  payload = null,
  loading,
  suspended = false,
  backgroundWidget = false,
  heading,
}: {
  heading?: string;
  pluginId: string;
  entrypoint?: string;
  payload?: Json;
  loading?: ReactNode;
  suspended?: boolean;
  backgroundWidget?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(document.visibilityState === 'visible');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [values, setValues] = useState<EventValues>({});
  const query = useQuery({
    queryKey: ['plugin-widget', pluginId, entrypoint, payload],
    networkMode: 'always',
    queryFn: async () => {
      const node = await call<unknown>('plugin_invoke', { id: pluginId, entrypoint, payload });
      validateNode(node);
      return node;
    },
    enabled: (visible || backgroundWidget) && !suspended,
    retry: false,
    staleTime: 500,
    refetchInterval: (query) =>
      visible && !backgroundWidget && !suspended && !busy && !query.state.error ? 1000 : false,
    refetchIntervalInBackground: false,
  });
  useEffect(() => {
    let intersecting = true;
    const update = () => setVisible(intersecting && document.visibilityState === 'visible');
    const observer =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver((entries) => {
            intersecting = entries[0]?.isIntersecting ?? true;
            update();
          });
    if (host.current) observer?.observe(host.current);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  async function action(spec: UiAction, event: EventValues = {}) {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const data = isRecord(spec.payload)
        ? spec.payload
        : spec.payload === undefined || spec.payload === null
          ? {}
          : { data: spec.payload };
      const fieldId = string(event.fieldId);
      const currentValues =
        fieldId && event.value !== undefined ? { ...values, [fieldId]: event.value } : values;
      await call('plugin_invoke', {
        id: pluginId,
        entrypoint: spec.entrypoint,
        payload: { ...data, ...event, values: currentValues },
      });
      await query.refetch({ throwOnError: true });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '插件操作失败，请稍后重试。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div ref={host} className="plugin-ui-host" aria-busy={busy || query.isLoading}>
      {query.error ? (
        <WidgetError message={query.error.message} retry={() => void query.refetch()} />
      ) : query.data ? (
        <PluginBoundary key={`${pluginId}:${entrypoint}`} reset={() => void query.refetch()}>
          <WidgetContext.Provider
            value={{
              busy,
              heading,
              values,
              change: (id, value) => setValues((current) => ({ ...current, [id]: value })),
            }}
          >
            <DeclarativeNode
              node={query.data}
              onAction={(spec, event) => void action(spec, event)}
            />
          </WidgetContext.Provider>
        </PluginBoundary>
      ) : (
        (loading ?? <PageLoading size={44} label="正在加载组件" />)
      )}
      {actionError && (
        <div className="plugin-ui-action-error" role="alert">
          {actionError}
          <Button
            variant="ghost"
            aria-label="关闭组件错误提示"
            onClick={() => setActionError(null)}
          >
            关闭
          </Button>
        </div>
      )}
    </div>
  );
}

export function DeclarativeNode(props: { node: UiNode; onAction?: ActionHandler; path?: string }) {
  if (!props.node.id) return <DeclarativeNodeContents {...props} />;
  return (
    <div style={{ display: 'contents' }} data-plugin-node-id={props.node.id}>
      <DeclarativeNodeContents {...props} />
    </div>
  );
}

function PluginFloatingMenu({
  node,
  trigger,
  children,
}: {
  node: UiNode;
  trigger: (event?: EventValues) => void;
  children: ReactNode;
}) {
  const marker = useRef<HTMLSpanElement>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(!!node.props?.open);
  useEffect(() => {
    setOpen(!!node.props?.open);
  }, [node.props?.open]);
  useEffect(() => {
    const host = marker.current?.closest('.plugin-ui-host');
    const wrapper = [...(host?.querySelectorAll<HTMLElement>('[data-plugin-node-id]') ?? [])].find(
      (element) => element.dataset.pluginNodeId === node.props?.anchorId,
    );
    setAnchor((wrapper?.firstElementChild as HTMLElement) ?? null);
  }, [node.props?.anchorId, node.props?.open]);
  return (
    <>
      <span hidden ref={marker} />
      <FloatingMenu
        open={open && !!anchor}
        onOpenChange={(value) => {
          setOpen(value);
          trigger({ open: value });
        }}
        anchor={anchor}
        label={String(node.props?.label ?? '插件菜单')}
        placement={String(node.props?.placement ?? 'bottom-start') as 'bottom-start'}
        layout={node.props?.layout === 'toolbar' ? 'toolbar' : 'list'}
      >
        {children}
      </FloatingMenu>
    </>
  );
}

function DeclarativeNodeContents({
  node,
  onAction,
  path = 'root',
}: {
  node: UiNode;
  onAction?: ActionHandler;
  path?: string;
}) {
  const context = useContext(WidgetContext);
  const props = node.props ?? {};
  const id = node.id ?? path;
  if (path === 'root') validateNode(node);
  const children = node.children?.map((child, index) => (
    <DeclarativeNode
      key={child.id ?? index}
      node={child}
      onAction={onAction}
      path={`${path}.${index}`}
    />
  ));
  const trigger = (event?: EventValues) => {
    if (node.action && !context.busy) onAction?.(node.action, event);
  };
  switch (node.type) {
    case 'FloatingMenu':
      return (
        <PluginFloatingMenu node={node} trigger={trigger}>
          {children}
        </PluginFloatingMenu>
      );
    case 'FloatingMenuItem':
      return (
        <FloatingMenuItem
          aria-label={string(props.label) || undefined}
          disabled={context.busy || !!props.disabled}
          checked={typeof props.checked === 'boolean' ? props.checked : undefined}
          closeOnSelect={props.closeOnSelect !== false}
          onSelect={() => trigger()}
        >
          {children?.length ? children : string(props.text)}
        </FloatingMenuItem>
      );
    case 'FloatingMenuSeparator':
      return <FloatingMenuSeparator />;
    case 'Text':
      return (
        <Text
          text={string(props.text)}
          variant={string(props.variant, 'body') as 'body' | 'caption' | 'heading' | 'display'}
          muted={!!props.muted}
        />
      );
    case 'Icon':
      return <Icon name={string(props.name)} label={string(props.label) || undefined} />;
    case 'Button':
      return (
        <Button
          variant={
            (props.variant === 'secondary' ? 'default' : string(props.variant, 'default')) as
              'default' | 'primary' | 'ghost' | 'danger'
          }
          disabled={context.busy || !!props.disabled || !node.action || !onAction}
          onClick={() => trigger()}
        >
          {children?.length ? children : string(props.text, '操作')}
        </Button>
      );
    case 'Field':
      return (
        <Field label={string(props.label)} hint={string(props.hint) || undefined}>
          {children}
        </Field>
      );
    case 'Empty':
      return (
        <Empty
          title={string(props.title)}
          description={string(props.description) || undefined}
          action={children}
        />
      );
    case 'Surface':
      return <Surface>{children}</Surface>;
    case 'ActionGroup':
      return <ActionGroup>{children}</ActionGroup>;
    case 'ActionButton':
      return (
        <ActionButton
          label={string(props.label) || undefined}
          disabled={context.busy || !node.action || !onAction}
          onClick={() => trigger()}
        >
          {children?.length ? children : string(props.text, '操作')}
        </ActionButton>
      );
    case 'Switch':
      return <PluginCheckbox node={node} id={id} trigger={trigger} toggle />;
    case 'IconButton':
      return (
        <IconButton
          aria-label={string(props.label, string(props.text, '插件操作'))}
          variant={
            (props.variant === 'secondary' ? 'default' : string(props.variant, 'default')) as
              'default' | 'primary' | 'ghost' | 'danger'
          }
          disabled={context.busy || !!props.disabled || !node.action || !onAction}
          onClick={() => trigger()}
        >
          {children?.length ? children : string(props.text)}
        </IconButton>
      );
    case 'Slider':
      return <PluginSlider node={node} id={id} trigger={trigger} />;
    case 'Dialog':
      return (
        <PluginDialog node={node} trigger={trigger}>
          {children}
        </PluginDialog>
      );
    case 'DialogFooter':
      return <DialogFooter>{children}</DialogFooter>;
    case 'Badge':
      return (
        <Badge color={props.tone === 'neutral' ? 'gray' : string(props.tone, 'blue')}>
          {string(props.text)}
        </Badge>
      );
    case 'Card':
      return (
        <Card
          title={
            path === 'root' && context.heading === props.title
              ? undefined
              : string(props.title) || undefined
          }
          description={string(props.description) || undefined}
        >
          {children}
        </Card>
      );
    case 'List':
      return <List emptyText={string(props.emptyText, '暂无内容')}>{children}</List>;
    case 'Progress': {
      const max = Math.max(1, finite(props.max, 100));
      const value = Math.max(0, Math.min(max, finite(props.value)));
      return <Progress max={max} value={value} label={string(props.label) || undefined} />;
    }
    case 'Input':
      return <PluginInput node={node} id={id} trigger={trigger} />;
    case 'Select':
      return <PluginSelect node={node} id={id} trigger={trigger} />;
    case 'Checkbox':
      return <PluginCheckbox node={node} id={id} trigger={trigger} />;
    case 'Chart':
      return <PluginChart props={props} />;
    case 'Layout':
      return (
        <Layout
          direction={props.direction === 'row' ? 'row' : 'column'}
          gap={finite(props.gap, 10)}
          align={string(props.align, 'stretch') as 'start' | 'end' | 'center' | 'stretch'}
        >
          {children}
        </Layout>
      );
    default:
      return null;
  }
}
function PluginInput({
  node,
  id,
  trigger,
}: {
  node: UiNode;
  id: string;
  trigger: (event?: EventValues) => void;
}) {
  const context = useContext(WidgetContext);
  const props = node.props ?? {};
  const external = string(props.value);
  const [value, setValue] = useState(external);
  const committedValue = useRef(external);
  useEffect(() => {
    committedValue.current = external;
    setValue(external);
  }, [external]);
  function change(next: string) {
    committedValue.current = next;
    setValue(next);
    context.change(id, next);
  }
  function commit() {
    trigger({ value: committedValue.current, fieldId: id });
  }
  const label = string(props.label);
  const placeholder = string(props.placeholder);
  const accessibleLabel = label || placeholder || '插件输入';
  if (props.inputType === 'number') {
    const numericValue = value.trim() ? Number(value) : NaN;
    const step = typeof props.step === 'number' ? props.step : undefined;
    return (
      <div className="plugin-ui-field">
        <NumberStepper
          label={label}
          aria-label={label ? undefined : accessibleLabel}
          value={Number.isFinite(numericValue) ? numericValue : NaN}
          minValue={typeof props.min === 'number' ? props.min : undefined}
          maxValue={typeof props.max === 'number' ? props.max : undefined}
          step={step}
          formatOptions={{ maximumFractionDigits: 100 }}
          isDisabled={context.busy}
          commitBehavior={step === undefined ? 'validate' : 'snap'}
          onChange={(next) => change(Number.isFinite(next) ? String(next) : '')}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            }
          }}
          inputProps={{ placeholder }}
        />
      </div>
    );
  }
  return (
    <label className="plugin-ui-field">
      {label && <span>{label}</span>}
      <Input
        value={value}
        type={props.inputType === 'search' ? 'search' : 'text'}
        placeholder={placeholder}
        disabled={context.busy}
        aria-label={accessibleLabel}
        onChange={(event) => change(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
        }}
      />
    </label>
  );
}
function PluginSelect({
  node,
  id,
  trigger,
}: {
  node: UiNode;
  id: string;
  trigger: (event?: EventValues) => void;
}) {
  const context = useContext(WidgetContext);
  const props = node.props ?? {};
  const external = string(props.value);
  const [value, setValue] = useState(external);
  useEffect(() => setValue(external), [external]);
  const options = Array.isArray(props.options) ? props.options.filter(isRecord) : [];
  return (
    <label className="plugin-ui-field">
      {props.label && <span>{string(props.label)}</span>}
      <Select
        value={value}
        aria-label={string(props.label, '插件选择')}
        disabled={context.busy}
        onChange={(event) => {
          const next = event.target.value;
          setValue(next);
          context.change(id, next);
          trigger({ value: next, fieldId: id });
        }}
      >
        <option value="" disabled>
          请选择
        </option>
        {options.map((option, index) => (
          <option key={`${string(option.value)}:${index}`} value={string(option.value)}>
            {string(option.label)}
          </option>
        ))}
      </Select>
    </label>
  );
}
function PluginCheckbox({
  node,
  id,
  trigger,
  toggle = false,
}: {
  node: UiNode;
  id: string;
  trigger: (event?: EventValues) => void;
  toggle?: boolean;
}) {
  const context = useContext(WidgetContext);
  const props = node.props ?? {};
  const [checked, setChecked] = useState(!!props.checked);
  useEffect(() => setChecked(!!props.checked), [props.checked]);
  const Control = toggle ? Switch : Checkbox;
  return (
    <label className="plugin-ui-checkbox">
      <Control
        checked={checked}
        disabled={context.busy || !!props.disabled}
        aria-label={string(props.label, '插件开关')}
        onChange={(event) => {
          const next = event.target.checked;
          setChecked(next);
          context.change(id, next);
          trigger({ checked: next, value: next, fieldId: id });
        }}
      />
      <span>{string(props.label)}</span>
    </label>
  );
}
function PluginSlider({
  node,
  id,
  trigger,
}: {
  node: UiNode;
  id: string;
  trigger: (event?: EventValues) => void;
}) {
  const context = useContext(WidgetContext);
  const props = node.props ?? {};
  const external = finite(props.value);
  const [value, setValue] = useState(external);
  useEffect(() => setValue(external), [external]);
  return (
    <label className="plugin-ui-field">
      {props.label && <span>{string(props.label)}</span>}
      <Slider
        value={value}
        min={finite(props.min, 0)}
        max={finite(props.max, 100)}
        step={props.step === 'any' ? 'any' : finite(props.step, 1)}
        disabled={context.busy || !!props.disabled}
        aria-label={string(props.label, '插件滑块')}
        onChange={(event) => {
          const next = event.target.valueAsNumber;
          setValue(next);
          context.change(id, next);
        }}
        onValueCommit={(next) => trigger({ value: next, fieldId: id })}
      />
    </label>
  );
}
function PluginDialog({
  node,
  trigger,
  children,
}: {
  node: UiNode;
  trigger: (event?: EventValues) => void;
  children: ReactNode;
}) {
  const props = node.props ?? {};
  const [open, setOpen] = useState(!!props.open);
  useEffect(() => setOpen(!!props.open), [props.open]);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        trigger({ open: next });
      }}
      title={string(props.title)}
      description={string(props.description) || undefined}
      size={props.size === 'compact' ? 'compact' : 'default'}
    >
      {children}
    </Dialog>
  );
}
function PluginChart({ props }: { props: Record<string, Json> }) {
  return (
    <Chart
      values={props.values as number[] | undefined}
      labels={props.labels as string[] | undefined}
      chartType={props.chartType as 'bar' | 'line' | 'donut' | undefined}
    />
  );
}
