import { useState, type CSSProperties } from 'react';
import { Button, Dialog, SegmentedControl } from '@islune/ui';
import { LayoutGrid, resolveIcon } from '@islune/ui/icons';
import { system, type Definition } from './layout';
import { SystemWidget } from './SystemWidget';

function Example({ d }: { d: Definition }) {
  if (d.pluginId === system) return <SystemWidget id={d.id} />;

  const preview = d.preview ?? {};
  const Icon = resolveIcon(d.icon) ?? LayoutGrid;
  return (
    <div className="tile-stack plugin-preview">
      <strong>
        <Icon />
        {d.title}
      </strong>
      {preview.value && <b data-long={preview.value.length > 6}>{preview.value}</b>}
      {preview.rows?.slice(0, 3).map((line, i) => (
        <small key={i}>{line}</small>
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
