import { useQuery } from '@tanstack/react-query';
import { call, settings } from './core';

export const generalPreferencesKey = ['general'] as const;

export type CloseMode = 'ask' | 'exit' | 'tray';

export interface GeneralPreferences {
  closeMode?: CloseMode;
  closeToTray?: boolean;
  startupPage?: string;
  restoreSession?: boolean;
  rememberWindowPosition?: boolean;
  rememberWindowSize?: boolean;
  alwaysOnTop?: boolean;
  preloadPlugins?: boolean;
  retainPluginPages?: boolean;
}

type EditablePreference = Pick<
  GeneralPreferences,
  | 'closeMode'
  | 'startupPage'
  | 'rememberWindowPosition'
  | 'rememberWindowSize'
  | 'alwaysOnTop'
  | 'preloadPlugins'
  | 'retainPluginPages'
>;

export type GeneralPreference = {
  [Key in keyof EditablePreference]-?: { key: Key; value: NonNullable<EditablePreference[Key]> };
}[keyof EditablePreference];

export function useGeneralPreferences() {
  return useQuery({
    queryKey: generalPreferencesKey,
    queryFn: () => settings.get<GeneralPreferences>('general.preferences'),
    networkMode: 'always',
  });
}

export function setGeneralPreference(preference: GeneralPreference) {
  return call<GeneralPreferences>('general_preference_set', { preference });
}

export function closeMode(preferences?: GeneralPreferences | null): CloseMode {
  if (
    preferences?.closeMode === 'ask' ||
    preferences?.closeMode === 'exit' ||
    preferences?.closeMode === 'tray'
  )
    return preferences.closeMode;
  if (preferences?.closeToTray === true) return 'tray';
  return preferences?.closeToTray === false ? 'exit' : 'ask';
}

export function startupPage(preferences?: GeneralPreferences | null): string {
  return preferences?.startupPage ?? (preferences?.restoreSession === true ? 'last' : '/');
}
