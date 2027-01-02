import { z } from 'zod';
import settingsSchema from '../schemas/settings.schema.json' with { type: 'json' };

import { PLUGIN_SYSTEM } from '@islune/plugin-protocol/system';
export { PLUGIN_SYSTEM };
export * from '@islune/plugin-protocol/database';
export const API_VERSION = '1.x' as const;
export const permissions = [
  'storage.own',
  'notifications.send',
  'resources.read',
  'resources.write',
  'events.publish',
  'events.subscribe',
  'scheduler.own',
  'files.select',
  'clipboard.image',
  'links.open',
] as const;
export const PermissionSchema = z.enum(permissions);
const identity = z
  .string()
  .regex(/^(?:official\.[a-z][a-z0-9-]*|[a-z][a-z0-9]*(?:\.[a-z][a-z0-9-]*){2,})$/)
  .max(128);
const relativePath = z
  .string()
  .min(1)
  .max(240)
  .refine(
    (p) =>
      !p.includes('\\') &&
      !p.includes(':') &&
      !p.startsWith('/') &&
      p.split('/').every((s) => s !== '.' && s !== '..' && s.length > 0),
    'Use a package-relative path',
  );
const mobileHtml = z
  .string()
  .max(240)
  .regex(/^ui\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.html$/);
const entrypoint = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);
const contribution = z.object({
  id: z.string().regex(/^[a-z][a-z0-9._-]{0,95}$/),
  name: z.string().min(1).max(100),
  description: z.string().max(1000).optional(),
  icon: z.string().max(64).optional(),
  entrypoint: entrypoint.optional(),
});
const size = z
  .object({ w: z.number().int().min(1).max(24), h: z.number().int().min(1).max(48) })
  .strict();
export const WidgetSchema = contribution
  .extend({
    entrypoint,
    defaultSize: size,
    minSize: size.optional(),
    maxSize: size.optional(),
    group: z.string().trim().min(1).max(40).optional(),
    preview: z
      .object({
        value: z.string().max(40).optional(),
        rows: z.array(z.string().max(64)).max(4).optional(),
        progress: z.number().min(0).max(100).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    ({ defaultSize, minSize, maxSize }) =>
      (['w', 'h'] as const).every(
        (key) =>
          (minSize?.[key] ?? 1) <= defaultSize[key] && defaultSize[key] <= (maxSize?.[key] ?? 48),
      ),
    'Widget defaultSize must be within minSize and maxSize',
  );
export const WidgetsFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    widgets: z.array(WidgetSchema).max(64),
  })
  .strict();
export type PluginWidgetDefinition = z.infer<typeof WidgetSchema>;

const optionBase = {
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9._-]{0,95}$/),
  label: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
};
export const PluginSettingOptionSchema = z.discriminatedUnion('type', [
  z.object({ ...optionBase, type: z.literal('boolean'), default: z.boolean() }).strict(),
  z.object({ ...optionBase, type: z.literal('text'), default: z.string().max(1000) }).strict(),
  z.object({ ...optionBase, type: z.literal('number'), default: z.number() }).strict(),
  z
    .object({
      ...optionBase,
      type: z.literal('select'),
      default: z.string().min(1).max(100),
      choices: z
        .array(
          z
            .object({ value: z.string().min(1).max(100), label: z.string().min(1).max(100) })
            .strict(),
        )
        .min(1)
        .max(32),
    })
    .strict(),
]);
export type PluginSettingOption = z.infer<typeof PluginSettingOptionSchema>;

export type PluginValueOption =
  | Exclude<PluginSettingOption, { type: 'number' }>
  | (Extract<PluginSettingOption, { type: 'number' }> & {
      min?: number;
      max?: number;
      integer?: boolean;
    });

export type PluginActionOption = {
  key: string;
  label: string;
  description?: string;
  type: 'action';
  action: string;
};

export type PluginSettings = {
  beforeSave?: string;
  schemaVersion: 1;
  groups: {
    id: string;
    title: string;
    description?: string;
    options: (PluginValueOption | PluginActionOption)[];
  }[];
};

const settingsDocumentSchema = z.fromJSONSchema(
  settingsSchema as Parameters<typeof z.fromJSONSchema>[0],
);

export function parsePluginSettings(
  input: unknown,
  actions: readonly string[] = [],
): PluginSettings {
  const settings = settingsDocumentSchema.parse(input) as PluginSettings;
  const groups = new Set<string>();
  const keys = new Set<string>();
  for (const group of settings.groups) {
    if (groups.has(group.id)) throw new Error('Setting groups must have unique IDs.');
    groups.add(group.id);
    for (const option of group.options) {
      if (keys.has(option.key) || keys.size >= 128)
        throw new Error('Settings must have unique keys with a maximum of 128 options.');
      keys.add(option.key);
      if (option.type === 'action') {
        if (option.action.startsWith('invoke.')) {
          const name = option.action.slice('invoke.'.length);
          if (!actions.includes(name))
            throw new Error('Settings action must be declared in entrypoints.actions.');
        } else if (option.action.startsWith('reset.')) {
          const prefix = option.action.slice('reset.'.length) + '.';
          if (
            !settings.groups.some((section) =>
              section.options.some(
                (field) => field.type !== 'action' && field.key.startsWith(prefix),
              ),
            )
          )
            throw new Error('Reset actions must match a declared settings prefix.');
        } else if (!/^collection\.[A-Za-z][A-Za-z0-9._-]*$/.test(option.action)) {
          throw new Error('Unsupported settings action.');
        }
      }
      if (
        option.type === 'select' &&
        (new Set(option.choices.map((choice) => choice.value)).size !== option.choices.length ||
          !option.choices.some((choice) => choice.value === option.default))
      )
        throw new Error('Select choices must be unique and include the default.');
      if (
        option.type === 'number' &&
        ((option.integer && !Number.isSafeInteger(option.default)) ||
          option.default < (option.min ?? -Infinity) ||
          option.default > (option.max ?? Infinity))
      )
        throw new Error('Numeric defaults must satisfy their bounds.');
    }
  }
  return settings;
}

export const ManifestSchema = z
  .object({
    id: identity,
    name: z.string().min(1).max(100),
    version: z.string().regex(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/),
    apiVersion: z.literal(API_VERSION),
    systemVersion: z.enum(['1.0', PLUGIN_SYSTEM.version]),
    platforms: z
      .array(z.enum(['desktop', 'mobile']))
      .min(1)
      .max(2)
      .optional(),
    description: z.string().max(2000).optional(),
    author: z.string().max(200).optional(),
    dbNamespace: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
    entrypoints: z
      .object({
        wasm: relativePath,
        surface: z.literal('embedded').optional(),
        mobileUi: mobileHtml.optional(),
        ui: relativePath
          .refine((p) => p.startsWith('ui/'), 'UI assets must be inside ui/')
          .optional(),
        actions: z.array(entrypoint).max(32).optional(),
      })
      .strict(),
    permissions: z.array(PermissionSchema).max(permissions.length),
    pluginData: z.object({ downloadAll: z.boolean().optional() }).strict().optional(),
    contributes: z
      .object({
        pages: z
          .array(
            contribution
              .extend({ path: relativePath.optional(), mobilePath: mobileHtml.optional() })
              .strict(),
          )
          .max(32)
          .default([]),
        sidebar: z
          .array(contribution.extend({ pageId: z.string().max(96) }).strict())
          .max(32)
          .default([]),
        widgets: z.array(WidgetSchema).max(64).default([]),
        commands: z
          .array(
            contribution.extend({ entrypoint, shortcut: z.string().max(64).optional() }).strict(),
          )
          .max(64)
          .default([]),
        settings: z.array(contribution.extend({ entrypoint }).strict()).max(32).default([]),
        search: z.array(contribution.extend({ entrypoint }).strict()).max(8).default([]),
        resources: z
          .array(
            contribution
              .extend({
                type: z.string().regex(/^[a-z][a-z0-9_-]{0,95}$/),
                table: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
                actions: z
                  .array(z.enum(['read', 'create', 'append']))
                  .min(1)
                  .max(3),
                appendFields: z
                  .array(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/))
                  .min(1)
                  .max(128)
                  .optional(),
                fields: z
                  .array(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/))
                  .max(128)
                  .optional(),
              })
              .strict(),
          )
          .max(16)
          .default([]),
        events: z
          .array(contribution.extend({ entrypoint, topic: z.string().max(128) }).strict())
          .max(32)
          .default([]),
      })
      .strict(),
  })
  .strict()
  .superRefine((manifest, ctx) => {
    if (
      manifest.entrypoints.surface &&
      !/^ui\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.html$/.test(manifest.entrypoints.ui ?? '')
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Embedded surfaces require an HTML entry under ui/.',
      });
    if (
      !manifest.entrypoints.ui &&
      (manifest.entrypoints.mobileUi || manifest.contributes.pages.some((page) => page.mobilePath))
    )
      ctx.addIssue({ code: 'custom', message: 'Mobile UI requires a default UI entry.' });
    if (manifest.platforms && new Set(manifest.platforms).size !== manifest.platforms.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate platform' });
    if (new Set(manifest.permissions).size !== manifest.permissions.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate permission' });
    const ids = Object.values(manifest.contributes)
      .flat()
      .map((item) => item.id);
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({ code: 'custom', message: 'Contribution IDs must be unique' });
    for (const resource of manifest.contributes.resources) {
      if (resource.actions.includes('append') !== !!resource.appendFields)
        ctx.addIssue({ code: 'custom', message: 'Declare append and appendFields together' });
    }
  });
export type PluginManifest = z.infer<typeof ManifestSchema>;
export type Permission = z.infer<typeof PermissionSchema>;

/** Provider output is data only; the host supplies identity and validates the declared page. */
export const SearchProviderHitSchema = z
  .object({
    id: z.string().min(1).max(256),
    title: z.string().min(1).max(200),
    excerpt: z.string().max(500).optional(),
    pageId: z.string().regex(/^[a-z][a-z0-9._-]{0,95}$/),
    payload: z.json().optional(),
  })
  .strict();
export type SearchProviderHit = z.infer<typeof SearchProviderHitSchema>;
export interface SearchProviderRequest {
  query: string;
  limit: number;
}
export interface SearchResult {
  id: string;
  title: string;
  excerpt?: string | null;
  pluginId: string;
  providerId?: string;
  pageId?: string;
  resourceType?: string;
  payload?: Json;
}
export interface SearchFailure {
  pluginId: string;
  providerId: string;
  code: string;
  message: string;
}
export interface SearchResponse {
  results: SearchResult[];
  failures: SearchFailure[];
}
export interface PluginContribution {
  id: string;
  pluginId: string;
  name: string;
  icon?: string;
  description?: string;
  entrypoint?: string;
  shortcut?: string;
}
export interface PluginContributions {
  commands?: PluginContribution[];
  pages?: PluginContribution[];
  settings?: PluginContribution[];
  search?: PluginContribution[];
}

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export interface PluginRequest {
  apiVersion: '1.x';
  requestId: string;
  operation: string;
  payload: Json;
  pluginId?: string;
}
export interface PluginResponse<T = Json> {
  apiVersion: '1.x';
  requestId: string;
  ok: boolean;
  data?: T;
  error?: { code: string; message: string };
}
/** Units per USD, keyed by currency code. Unavailable quotes are omitted. */
export type ExchangeRateTable = Partial<Record<string, { date: string; rate: number }>>;

export interface ResourceRef {
  pluginId: string;
  resourceType: string;
  resourceId: string;
}
export type ResourceAction = 'read' | 'create' | 'append';
export type ResourceFilter = { type?: string; actions?: ResourceAction[] };
export type ResourceProvider = {
  pluginId: string;
  pluginName: string;
  name: string;
  resourceType: string;
  actions: ResourceAction[];
  pageId: string | null;
};

export interface ResourceQuery {
  provider: string;
  resource: string;
  action?: 'read';
  where?: Record<string, Json>;
  limit?: number;
  orderBy?: string;
  descending?: boolean;
}
export interface ResourceCreate {
  provider: string;
  resource: string;
  values: Record<string, Json>;
}
export type UiComponent =
  | 'Text'
  | 'Icon'
  | 'Button'
  | 'Badge'
  | 'Card'
  | 'List'
  | 'Progress'
  | 'Input'
  | 'Select'
  | 'Checkbox'
  | 'Chart'
  | 'Layout'
  | 'Field'
  | 'Empty'
  | 'Surface'
  | 'ActionGroup'
  | 'ActionButton'
  | 'Switch'
  | 'IconButton'
  | 'Slider'
  | 'Dialog'
  | 'DialogFooter'
  | 'FloatingMenu'
  | 'FloatingMenuItem'
  | 'FloatingMenuSeparator';
// Floating menus use the same action protocol as buttons.
export interface UiNode {
  type: UiComponent;
  id?: string;
  props?: Record<string, Json>;
  children?: UiNode[];
  action?: { entrypoint: string; payload?: Json };
}
type ResourceWrite = {
  provider: string;
  resource: string;
  linkFrom?: { resource: string; id: string };
};

export type DatabaseStep =
  | (ResourceWrite & { operation: 'createResource'; values: Record<string, Json> })
  | (ResourceWrite & {
      operation: 'appendResource';
      id: string;
      field: string;
      value: Json;
      expectedVersion?: number;
    })
  | { operation: 'insert'; table: string; values: Record<string, Json> }
  | { operation: 'check'; table: string; id: string; expectedVersion: number }
  | {
      operation: 'update';
      table: string;
      id: string;
      values: Record<string, Json>;
      expectedVersion?: number;
    }
  | { operation: 'delete' | 'restore'; table: string; id: string; expectedVersion?: number };

export type DatabaseReceipt = { id: string; version: number };

export interface DatabaseQuery {
  table: string;
  fields?: string[];
  ids?: string[];
  after?: { id: string; value?: Json };
  conditions?: { field: string; op: 'lt' | 'lte' | 'gt' | 'gte' | 'ne'; value: Json }[];
  where?: Record<string, Json>;
  orderBy?: string | string[];
  descending?: boolean;
  limit?: number;
  offset?: number;
  deletedOnly?: boolean;
}
