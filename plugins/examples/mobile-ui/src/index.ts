import { createPluginContext, input, output, type UiNode } from '@workspace/plugin-sdk';
import { accents, defaults, normalize } from './values';

const context = createPluginContext();
const read = () => normalize(context.storage.get<typeof defaults>('values') ?? {});

export function load() {
  output(read());
}

export function save() {
  const values = normalize(input<Partial<typeof defaults>>() ?? {});
  context.storage.set('values', values);
  output(values);
}

export function render() {
  const payload = input<{ settings?: { title?: unknown } }>() ?? {};
  const values = read();
  const customTitle = payload.settings?.title;
  const title =
    (typeof customTitle === 'string' && customTitle.trim().slice(0, 60)) ||
    values.name ||
    defaults.name;
  output({
    type: 'Surface',
    children: [
      { type: 'Text', props: { text: title, variant: 'heading' } },
      {
        type: 'Text',
        props: {
          text: `${values.enabled ? '已启用' : '已关闭'} · ${accents[values.accent as keyof typeof accents]}${title !== values.name && values.name ? ` · ${values.name}` : ''}`,
          muted: true,
        },
      },
      { type: 'Progress', props: { value: values.level, max: 100, label: '强度' } },
    ],
  } satisfies UiNode);
}
