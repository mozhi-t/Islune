import { useSyncExternalStore } from 'react';

export type ThemeScheme = 'light' | 'dark';
export type ThemeMode = ThemeScheme | 'system';

export interface AppearancePreferences {
  theme?: ThemeMode;
  accentColor?: string;
}

export const accentPresets = [
  { id: 'blue', label: '蓝色', color: '#086ad8' },
  { id: 'violet', label: '紫色', color: '#7951c7' },
  { id: 'teal', label: '青色', color: '#008078' },
  { id: 'green', label: '绿色', color: '#33834e' },
  { id: 'orange', label: '橙色', color: '#bc5d22' },
  { id: 'rose', label: '玫红色', color: '#bc436b' },
] as const;

export function themeMode(value?: string): ThemeMode {
  return value === 'dark' || value === 'system' ? value : 'light';
}

export function accentSelection(value?: string) {
  const preset = accentPresets.find(({ id }) => id === value);
  if (preset) return preset;
  if (typeof value === 'string' && /^#[\da-f]{6}$/i.test(value)) {
    return { id: 'custom', label: '自定义颜色', color: value.toLowerCase() } as const;
  }
  return accentPresets[0];
}

const darkPreference = '(prefers-color-scheme: dark)';
const systemIsDark = () => matchMedia(darkPreference).matches;
function subscribeSystemTheme(listener: () => void) {
  const media = matchMedia(darkPreference);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}

export function useThemeScheme(mode?: ThemeMode): ThemeScheme {
  const dark = useSyncExternalStore(subscribeSystemTheme, systemIsDark, () => false);
  return mode === 'dark' || (mode === 'system' && dark) ? 'dark' : 'light';
}

function rgb(hex: string) {
  return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
}

function luminance(channels: number[]) {
  const [red, green, blue] = channels.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

function accessibleAccent(color: string, scheme: ThemeScheme) {
  const channels = rgb(color);
  const dark = scheme === 'dark';
  // Use the control surface, which provides less contrast than the page surface.
  const surface = luminance(rgb(dark ? '#30353e' : '#f1f2f4'));
  const hasContrast = (value: number[]) => {
    const ink = luminance(value);
    return (Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05) >= 4.5;
  };
  if (hasContrast(channels)) return color;

  const endpoint = dark ? 255 : 0;
  const mix = (ratio: number) =>
    channels.map((channel) => Math.round(channel + (endpoint - channel) * ratio));
  let low = 0;
  let high = 1;
  for (let step = 0; step < 8; step++) {
    const middle = (low + high) / 2;
    if (hasContrast(mix(middle))) high = middle;
    else low = middle;
  }
  return `#${mix(high)
    .map((channel) => channel.toString(16).padStart(2, '0'))
    .join('')}`;
}

export function applyUiAppearance(scheme: ThemeScheme, preference?: string, animateAccent = false) {
  const root = document.documentElement;
  const selection = accentSelection(preference);
  const accent = accessibleAccent(selection.color, scheme);
  // At this luminance, black and white provide equal contrast against the accent.
  const onAccent = luminance(rgb(accent)) > 0.179 ? '#000' : '#fff';
  root.toggleAttribute('data-accent-transition', animateAccent && root.dataset.theme === scheme);
  root.dataset.theme = scheme;
  root.toggleAttribute('data-colored-accent', selection.id !== 'blue');
  root.style.setProperty('--accent-target', accent);
  root.style.setProperty('--accent-foreground', onAccent);
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', scheme === 'dark' ? '#181a1f' : '#ffffff');
}
