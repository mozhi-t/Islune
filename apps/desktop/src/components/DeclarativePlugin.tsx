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
import {
  Activity,
  BookOpen,
  CalendarDays,
  Check,
  Circle,
  Clock,
  FileText,
  Lightbulb,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  Shapes,
  Star,
  Timer,
  Wallet,
} from 'lucide-react';
import { Badge, Button, Input } from '@islune/ui';
import type { Json, UiNode } from '@workspace/plugin-protocol';
import { call } from '../services/core';
import './DeclarativePlugin.css';

type UiAction = NonNullable<UiNode['action']>;
type EventValues = Record<string, Json>;
type ActionHandler = (action: UiAction, event?: EventValues) => void;
const WidgetContext = createContext<{
  busy: boolean;
  values: EventValues;
  change: (id: string, value: Json) => void;
}>({ busy: false, values: {}, change: () => {} });
const allowedProps: Record<string, string[]> = {
  Text: ['text', 'variant', 'muted'],
  Icon: ['name', 'label'],
  Button: ['text', 'variant', 'disabled'],
  Badge: ['text', 'tone'],
  Card: ['title', 'description'],
  List: ['emptyText'],
  Progress: ['value', 'max', 'label'],
  Input: ['label', 'value', 'placeholder', 'inputType'],
  Select: ['label', 'value', 'options'],
  Checkbox: ['label', 'checked'],
  Chart: ['labels', 'values', 'chartType'],
  Layout: ['direction', 'gap', 'align'],
};
const iconNames = {
  activity: Activity,
  'book-open': BookOpen,
  calendar: CalendarDays,
  'calendar-days': CalendarDays,
  check: Check,
  clock: Clock,
  'file-text': FileText,
  lightbulb: Lightbulb,
  play: Play,
  plus: Plus,
  'rotate-ccw': RotateCcw,
  settings: Settings2,
  shapes: Shapes,
  star: Star,
  timer: Timer,
  wallet: Wallet,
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
  if (['muted', 'disabled', 'checked'].includes(key)) return typeof value === 'boolean';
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
    direction: ['row', 'column'],
    align: ['start', 'center', 'end', 'stretch'],
    chartType: ['bar', 'line', 'donut'],
    inputType: ['text', 'number', 'search'],
    tone: ['neutral', 'blue', 'green', 'orange', 'red'],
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
}: {
  pluginId: string;
  entrypoint?: string;
  payload?: Json;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(document.visibilityState === 'visible');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [values, setValues] = useState<EventValues>({});
  const query = useQuery({
    queryKey: ['plugin-widget', pluginId, entrypoint, payload],
    queryFn: async () => {
      const node = await call<unknown>('plugin_invoke', { id: pluginId, entrypoint, payload });
      validateNode(node);
      return node;
    },
    enabled: visible,
    retry: false,
    staleTime: 500,
    refetchInterval: (query) => (visible && !busy && !query.state.error ? 1000 : false),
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
    <div ref={host} className="plugin-ui-host" aria-busy={busy}>
      {query.error ? (
        <WidgetError message={query.error.message} retry={() => void query.refetch()} />
      ) : query.data ? (
        <PluginBoundary key={`${pluginId}:${entrypoint}`} reset={() => void query.refetch()}>
          <WidgetContext.Provider
            value={{
              busy,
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
        <p className="muted plugin-ui-loading">正在加载组件…</p>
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

export function DeclarativeNode({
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
    case 'Text':
      return (
        <p
          className={`plugin-ui-text plugin-ui-text-${string(props.variant, 'body')} ${props.muted ? 'muted' : ''}`}
        >
          {string(props.text)}
        </p>
      );
    case 'Icon': {
      const Icon = iconNames[string(props.name) as keyof typeof iconNames] ?? Circle;
      return (
        <Icon
          className="plugin-ui-icon"
          size={20}
          role="img"
          aria-label={string(props.label, string(props.name, '图标'))}
        />
      );
    }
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
          {string(props.text, '操作')}
        </Button>
      );
    case 'Badge':
      return (
        <Badge color={props.tone === 'neutral' ? 'gray' : string(props.tone, 'blue')}>
          {string(props.text)}
        </Badge>
      );
    case 'Card':
      return (
        <section className="plugin-ui-card">
          {props.title && <h3>{string(props.title)}</h3>}
          {props.description && (
            <p className="muted plugin-ui-description">{string(props.description)}</p>
          )}
          <div className="plugin-ui-card-content">{children}</div>
        </section>
      );
    case 'List':
      return children?.length ? (
        <ul className="plugin-ui-list">
          {children.map((child, index) => (
            <li key={node.children?.[index]?.id ?? index}>{child}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">{string(props.emptyText, '暂无内容')}</p>
      );
    case 'Progress': {
      const max = Math.max(1, finite(props.max, 100));
      const value = Math.max(0, Math.min(max, finite(props.value)));
      return (
        <label className="plugin-ui-progress">
          {props.label && <span>{string(props.label)}</span>}
          <progress max={max} value={value} aria-label={string(props.label, '进度')} />
          <small>{Math.round((value / max) * 100)}%</small>
        </label>
      );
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
        <div
          className="plugin-ui-layout"
          style={{
            flexDirection: props.direction === 'row' ? 'row' : 'column',
            gap: Math.max(0, Math.min(48, finite(props.gap, 10))),
            alignItems: (
              {
                start: 'flex-start',
                end: 'flex-end',
                center: 'center',
                stretch: 'stretch',
              } as const
            )[string(props.align, 'stretch') as 'start' | 'end' | 'center' | 'stretch'],
          }}
        >
          {children}
        </div>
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
  useEffect(() => {
    setValue(external);
  }, [external]);
  function change(next: string) {
    setValue(next);
    context.change(id, next);
  }
  return (
    <label className="plugin-ui-field">
      {props.label && <span>{string(props.label)}</span>}
      <Input
        value={value}
        type={
          props.inputType === 'number' ? 'number' : props.inputType === 'search' ? 'search' : 'text'
        }
        placeholder={string(props.placeholder)}
        disabled={context.busy}
        aria-label={string(props.label, string(props.placeholder, '插件输入'))}
        onChange={(event) => change(event.target.value)}
        onBlur={() => trigger({ value, fieldId: id })}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            trigger({ value, fieldId: id });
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
      <select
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
      </select>
    </label>
  );
}
function PluginCheckbox({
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
  const [checked, setChecked] = useState(!!props.checked);
  useEffect(() => setChecked(!!props.checked), [props.checked]);
  return (
    <label className="plugin-ui-checkbox">
      <input
        type="checkbox"
        checked={checked}
        disabled={context.busy}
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
function PluginChart({ props }: { props: Record<string, Json> }) {
  const values = Array.isArray(props.values)
    ? props.values
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
        .slice(0, 256)
    : [];
  const labels = Array.isArray(props.labels) ? props.labels.map((value) => string(value)) : [];
  if (!values.length) return <p className="muted">暂无图表数据</p>;
  const low = Math.min(0, ...values);
  const high = Math.max(1, ...values);
  const range = high - low;
  const y = (value: number) => 110 - ((value - low) / range) * 100;
  const summary = values
    .map((value, index) => `${labels[index] ?? index + 1}: ${value}`)
    .join('，');
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  let offset = 0;
  return (
    <figure className="plugin-ui-chart">
      <svg viewBox="0 0 240 128" role="img" aria-label={summary}>
        <title>{summary}</title>
        {props.chartType === 'donut' ? (
          <g transform="translate(120 64) rotate(-90)">
            <circle r="42" fill="none" stroke="var(--border)" strokeWidth="16" />
            {values.map((value, index) => {
              const fraction = total ? Math.max(0, value) / total : 0;
              const start = offset;
              offset += fraction;
              return (
                <circle
                  key={index}
                  r="42"
                  pathLength="1"
                  fill="none"
                  stroke={`hsl(${210 + index * 47} 42% 58%)`}
                  strokeWidth="16"
                  strokeDasharray={`${fraction} ${1 - fraction}`}
                  strokeDashoffset={-start}
                />
              );
            })}
          </g>
        ) : props.chartType === 'line' ? (
          <polyline
            points={values
              .map(
                (value, index) =>
                  `${12 + (index / Math.max(1, values.length - 1)) * 216},${y(value)}`,
              )
              .join(' ')}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
        ) : (
          values.map((value, index) => (
            <rect
              key={index}
              x={12 + (index / values.length) * 216}
              y={Math.min(y(value), y(0))}
              width={Math.max(0.5, 216 / values.length - 5)}
              height={Math.max(0.5, Math.abs(y(value) - y(0)))}
              rx="2"
              fill="var(--accent)"
              opacity=".75"
            />
          ))
        )}
      </svg>
      <figcaption>
        {values.slice(0, 8).map((value, index) => (
          <span key={index}>
            {labels[index] ?? index + 1}
            <strong>{value}</strong>
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
