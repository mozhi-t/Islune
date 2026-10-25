import { createPluginContext, input, output, type Json, type UiNode } from '@workspace/plugin-sdk';

const context = createPluginContext();

export function render() {
  const state = context.storage.get<Record<string, Json>>('preferences') ?? {};
  output({
    type: 'GlassSurface',
    children: [
      { type: 'Text', props: { text: '插件玻璃控件', variant: 'heading' } },
      {
        type: 'GlassSwitch',
        id: 'enabled',
        props: { label: '启用提醒', checked: state.enabled !== false },
        action: { entrypoint: 'save' },
      },
      {
        type: 'GlassSlider',
        id: 'value',
        props: { label: '强度', value: typeof state.value === 'number' ? state.value : 50 },
        action: { entrypoint: 'save' },
      },
    ],
  } satisfies UiNode);
}

export function save() {
  const event = input<Record<string, Json>>();
  const current = context.storage.get<Record<string, Json>>('preferences') ?? {};
  const values =
    event.values && typeof event.values === 'object' && !Array.isArray(event.values)
      ? event.values
      : event;
  const next = { ...current, ...values };
  if (typeof event.fieldId === 'string') next[event.fieldId] = event.value;
  context.storage.set('preferences', next);
  output({ message: '插件设置已保存' });
}
