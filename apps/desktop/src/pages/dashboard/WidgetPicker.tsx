import { useState, type CSSProperties } from 'react';
import { Button, Dialog, DialogFooter, SegmentedControl } from '@islune/ui';
import { LayoutGrid, resolveIcon } from '@islune/ui/icons';
import { PanelTour } from '../../app/onboarding/PanelTour';
import { system, type Definition, type Widget } from './layout';
import { SystemWidget } from './SystemWidget';

export function WidgetPreview({ d }: { d: Definition }) {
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
  practice,
  onChoose,
  close,
}: {
  definitions: Definition[];
  replace: boolean;
  practice?: { current?: Widget };
  onChoose: (d: Definition) => boolean;
  close: () => void;
}) {
  const current = practice?.current;
  const sameWidget = (d: Definition) =>
    d.pluginId === current?.pluginId && d.id === current.widgetId;
  const plugins = definitions.filter((d) => d.pluginId !== system);
  const hasPluginChoice = plugins.some((d) => !sameWidget(d));
  const [category, setCategory] = useState(
    practice && hasPluginChoice && !replace ? 'plugins' : 'system',
  );
  const [full, setFull] = useState(false);
  const [lesson, setLesson] = useState(0);
  const providers = new Map<string, Map<string, Definition[]>>();
  for (const d of definitions) {
    if ((d.pluginId === system) !== (category === 'system')) continue;
    const groups = providers.get(d.pluginId) ?? new Map<string, Definition[]>();
    const entries = groups.get(d.group) ?? [];
    entries.push(d);
    groups.set(d.group, entries);
    providers.set(d.pluginId, groups);
  }
  const empty = category === 'plugins' && !hasPluginChoice;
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
              if (practice) setLesson(1);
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
                        <WidgetPreview d={d} />
                      </div>
                      <span>
                        {d.title} <small>{sameWidget(d) ? '当前' : d.w + ' × ' + d.h}</small>
                      </span>
                      <Button
                        className="widget-option"
                        disabled={sameWidget(d)}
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
      {practice && (
        <DialogFooter className="tour-hint-footer">
          <PanelTour
            index={lesson}
            onChange={setLesson}
            steps={[
              {
                target: '.picker-head',
                title: '选择组件来源',
                text: hasPluginChoice
                  ? '这里可以切换系统组件和插件组件。试着选一张插件卡片，看看它在主页上的样子。'
                  : '系统组件可以直接使用。启用带有小组件的插件后，它们会出现在「插件组件」里。',
              },
              empty
                ? {
                    target: '.picker-head [role="tab"]:first-of-type',
                    title: '试试系统组件',
                    text: '这里暂时没有其他可选的组件。切换到「系统组件」，选一张卡片继续练习。',
                    action: '切换来源',
                  }
                : {
                    target:
                      category === 'plugins' && plugins.length === 1
                        ? '.widget-gallery .example'
                        : '.dialog-body',
                    title: replace ? '换一张卡片' : '把小组件放到主页上',
                    text: replace
                      ? '标有「当前」的是原来的组件。点击另一张卡片替换它，原来的位置会尽量保留。'
                      : '卡片下的数字表示它占用的列数和行数。点击喜欢的卡片试试，练习不会保存到主页。',
                    action: '点击卡片',
                  },
            ]}
          />
        </DialogFooter>
      )}
    </Dialog>
  );
}
