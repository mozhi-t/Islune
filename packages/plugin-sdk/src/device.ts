export type PluginDevice = 'desktop' | 'mobile';

/** Device class comes from the host, independent of rotation, touch and viewport size. */
export function getPluginDevice(): PluginDevice {
  return typeof document !== 'undefined' &&
    document.documentElement?.dataset.isluneDevice === 'mobile'
    ? 'mobile'
    : 'desktop';
}
