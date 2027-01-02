import type { ThemeMode } from '@islune/ui/appearance';
import type { CloseMode } from '../../services/general-preferences';
import type { CatalogOffer } from '../../pages/plugins/plugin-management';

export const steps = [
  'welcome',
  'language',
  'appearance',
  'general',
  'storage',
  'plugins',
  'complete',
] as const;
export type SetupStep = (typeof steps)[number];
export type SetupMode = 'fresh' | 'desktop' | 'preview';
export type StoragePreview = 'empty' | 'existing';

export interface SetupPreferences {
  theme: ThemeMode;
  reduceMotion: boolean;
  highContrast?: boolean;
  closeMode: CloseMode;
}
export const defaults: SetupPreferences = {
  theme: 'system',
  reduceMotion: false,
  closeMode: 'ask',
};

export function resumeStep(step: string | null, adopting: boolean): SetupStep {
  if (adopting || step === 'add' || step === 'storage') return 'storage';
  if (step === 'plugins' || step === 'complete') return step;
  return 'welcome';
}

export function pendingSetup(completed: boolean | null, step: string | null) {
  if (completed !== false || !step || resumeStep(step, false) === 'welcome') return null;
  return { step };
}

export interface Catalog {
  remote: string[];
  offers: CatalogOffer[] | null;
  error?: string | null;
}

export function pluginPlan(catalog: Catalog, installed: readonly string[]) {
  const missing = [...new Set(catalog.remote)].filter((id) => !installed.includes(id));
  const offers = (catalog.offers ?? []).filter((item) => !installed.includes(item.id));
  return {
    restoring: catalog.remote.length > 0,
    available: catalog.remote.length ? offers.filter((item) => missing.includes(item.id)) : offers,
    unavailable: missing.filter((id) => !offers.some((item) => item.id === id)),
  };
}

export function previewCatalog(source?: StoragePreview): Catalog {
  return {
    remote: source === 'existing' ? ['demo.notes', 'demo.fragments', 'demo.task-list'] : [],
    offers: [
      ['demo.notes', '笔记'],
      ['demo.fragments', '碎片笔记'],
      ['demo.task-list', '任务清单'],
      ['demo.subscriptions', '订阅管理'],
      ['demo.whiteboard', '白板'],
    ].map(([id, name]) => ({ id, name, version: '1.0.0', sha256: '' })),
  };
}
