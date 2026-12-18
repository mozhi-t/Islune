import { useState, type CSSProperties } from 'react';
import { Button, Dialog, SegmentedControl } from '@islune/ui';
import { CompactRows, TaskCompletion } from './CompactRows';
import { canonicalId, legacyWidget } from './legacy-widgets';
import { widgetIcon } from './widget-icon';
import { system, type Definition } from './layout';
import { SystemWidget } from './SystemWidget';

function Example({ d }: { d: Definition }) {
  if (d.pluginId === system) return <SystemWidget id={d.id} />;

  const id = d.pluginId.startsWith('official.') ? canonicalId(d.id) : '';
  const p = d.preview;
  const preview =
    p && (p.value || p.rows?.length || typeof p.progress === 'number')
      ? p
      : (legacyWidget(d.pluginId, id)?.preview ?? { value: '6 / 8', progress: 75 });
  const Icon = widgetIcon(d.pluginId);
  const rows = Array.isArray(preview.rows) ? preview.rows.slice(0, 3) : [];
  if (d.pluginId === 'official.task-list' && ['today-progress', 'task-progress'].includes(id)) {
    const sample = rows.length === 2 ? rows : (legacyWidget(d.pluginId, id)?.preview.rows ?? []);
    return (
      <div className="tile-stack plugin-preview">
        <strong>
          <Icon />
          {d.title}
        </strong>
        <TaskCompletion
          percent={Math.max(0, Math.min(100, preview.progress ?? 0))}
          counts={sample}
        />
      </div>
    );
  }
  const note = ['quick-note', 'quick-fragment', 'note-preview', 'random-fragment'].includes(id);
  const lines = rows.map((row, index) => {
    const [title, extra] =
      d.pluginId === 'official.subscriptions' ? String(row).split(' · ') : [String(row)];
    const meta =
      d.pluginId === 'official.task-list'
        ? (id === 'today-tasks' ? ['09:30', '14:00', '全天'] : ['今天', '明天', '周五'])[index]
        : d.pluginId === 'official.whiteboard'
          ? [12, 8, 24][index] + ' 个元素'
          : d.pluginId === 'official.notes'
            ? ['今天', '昨天', '周一'][index]
            : extra;
    return { title, meta, priority: index + 1 };
  });
  const amounts = lines.map(({ meta }) => Number(meta?.replace(/[^.0-9]/g, '')) || 0);
  const captions: Record<string, string> = {
    'subscription-count': '6 有效 · 2 试用',
    'task-count': '已完成 18 项',
    'today-pending': '项待办',
    'note-count': '条灵感',
  };
  return (
    <div className="tile-stack plugin-preview">
      <strong>
        <Icon />
        {d.title}
      </strong>
      {preview.value && <b>{preview.value}</b>}
      {Object.hasOwn(captions, id) && <small>{captions[id]}</small>}
      {id === 'monthly-cost' && (
        <div className="sample-cost">
          <span>
            本月实际<b>¥ 96</b>
          </span>
          <span>
            预计支出<b>¥ 156</b>
          </span>
        </div>
      )}
      {rows.length > 0 &&
        (id === 'category-expenses' ? (
          <div className="sample-cost">
            {lines.map(({ title, meta }, i) => (
              <div key={i}>
                <span>
                  {title}
                  <b>{meta}</b>
                </span>
                <span className="bar">
                  <i style={{ width: (100 * amounts[i]) / Math.max(1, ...amounts) + '%' }} />
                </span>
              </div>
            ))}
          </div>
        ) : id === 'board-preview' ? (
          <div className="sample-board">
            <span>调研</span>
            <span>原型</span>
            <span>测试</span>
          </div>
        ) : note ? (
          <div className="sample-note">
            {rows.map((row, i) => (
              <span key={i}>{row}</span>
            ))}
          </div>
        ) : (
          <CompactRows pluginId={d.pluginId} lines={lines} />
        ))}
      {typeof preview.progress === 'number' && (
        <span className="bar">
          <i style={{ width: Math.max(0, Math.min(100, preview.progress)) + '%' }} />
        </span>
      )}
    </div>
  );
}
export function WidgetPicker({
  definitions,
  replace,
  onChoose,
  close,
}: {
  definitions: Definition[];
  replace: boolean;
  onChoose: (d: Definition) => boolean;
  close: () => void;
}) {
  const [category, setCategory] = useState('system');
  const [full, setFull] = useState(false);
  const providers = new Map<string, Map<string, Definition[]>>();
  for (const d of definitions) {
    if ((d.pluginId === system) !== (category === 'system')) continue;
    const groups = providers.get(d.pluginId) ?? new Map<string, Definition[]>();
    const entries = groups.get(d.group) ?? [];
    entries.push(d);
    groups.set(d.group, entries);
    providers.set(d.pluginId, groups);
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
      title={replace ? '替换小组件' : '添加小组件'}
      headingActions={
        <div className="picker-head">
          <SegmentedControl
            label="组件来源"
            value={category}
            onValueChange={(v) => {
              setCategory(v);
              setFull(false);
            }}
            options={[
              { value: 'system', label: '系统组件' },
              { value: 'plugins', label: '插件组件' },
            ]}
          />
        </div>
      }
    >
      {full && (
        <p className="picker-warning" role="alert">
          空位不足，请缩小或移除其他组件。
        </p>
      )}
      <div className="widget-gallery">
        {!providers.size && <p>启用提供小组件的插件后，即可在这里添加。</p>}
        {[...providers].map(([provider, groups]) => (
          <div key={provider} className={provider === system ? 'picker-system' : 'picker-provider'}>
            {[...groups].map(([group, entries]) => (
              <section key={group}>
                <h3>{group}</h3>
                <div className="example-row">
                  {entries.map((d) => (
                    <div
                      className="example"
                      style={
                        {
                          '--preview-width':
                            Math.max(105, Math.min(52 * d.w, (146 * d.w) / d.h)) + 'px',
                        } as CSSProperties
                      }
                      key={d.pluginId + ':' + d.id}
                    >
                      <div
                        className="example-card"
                        data-id={d.id}
                        data-plugin={d.pluginId}
                        style={{ aspectRatio: String(d.w / d.h) }}
                        inert
                        aria-hidden
                      >
                        <Example d={d} />
                      </div>
                      <span>
                        {d.title}{' '}
                        <small>
                          {d.w} × {d.h}
                        </small>
                      </span>
                      <Button
                        className="widget-option"
                        aria-label={d.title + ' ' + d.w + '×' + d.h}
                        variant="ghost"
                        onClick={() => {
                          if (!onChoose(d)) setFull(true);
                        }}
                      />
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
