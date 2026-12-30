import { z } from 'zod';

const identifier = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
const entrypoint = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);
const version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const type = z.enum(['TEXT', 'INTEGER', 'REAL', 'JSON']);
const system = ['id', 'created_at', 'updated_at', 'deleted_at', 'version'];
const columns = z.array(identifier).min(1).max(32);
const expression = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('literal'), value: z.json() }),
  z.strictObject({ kind: z.literal('column'), column: identifier, cast: type.optional() }),
  z.strictObject({
    kind: z.literal('coalesce'),
    columns,
    fallback: z.json().optional(),
  }),
  z.strictObject({
    kind: z.literal('concat'),
    columns,
    separator: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal('split'),
    column: identifier,
    separator: z.string().min(1),
    index: z.number().int().min(0).max(65535),
  }),
]);
const step = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('renameTable'), from: identifier, to: identifier }),
  z.strictObject({ op: z.literal('retireTable'), table: identifier }),
  z.strictObject({
    op: z.literal('renameColumn'),
    table: identifier,
    from: identifier,
    to: identifier,
  }),
  z.strictObject({ op: z.literal('retireColumn'), table: identifier, column: identifier }),
  z.strictObject({
    op: z.literal('set'),
    table: identifier,
    column: identifier,
    value: expression,
    whenNull: z.boolean().optional(),
  }),
]);
const migration = z.strictObject({ to: version.min(2), steps: z.array(step).max(512) });
const column = z.strictObject({
  name: identifier,
  type,
  notNull: z.boolean().optional(),
  primaryKey: z.boolean().optional(),
  default: z.json().optional(),
});
const table = z.strictObject({
  name: identifier,
  columns: z.array(column).max(128),
  indexes: z
    .array(
      z.strictObject({
        name: identifier,
        columns: z.array(identifier).min(1).max(8),
        unique: z.boolean().optional(),
      }),
    )
    .max(16)
    .optional(),
  derived: z.boolean().optional(),
  onWrite: entrypoint.optional(),
  onIndex: entrypoint.optional(),
  history: z
    .strictObject({ setting: z.string().min(1).max(256), enabledColumn: identifier })
    .optional(),
  search: z
    .strictObject({
      title: z.union([identifier, z.literal('')]).optional(),
      fields: z.array(identifier).max(32).optional(),
    })
    .optional(),
  retention: z
    .strictObject({
      days: z.number().int().min(1).max(3650),
      setting: z.string().min(1).max(96).optional(),
      tombstone: z.boolean().optional(),
      preserve: z.array(identifier).optional(),
    })
    .optional(),
  notification: z
    .strictObject({
      at: identifier,
      title: z.string().min(1).max(512),
      body: identifier,
      localTime: z
        .string()
        .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
        .optional(),
      advance: identifier.optional(),
      unitMinutes: z.number().int().min(1).max(10080).optional(),
      filter: z.record(identifier, z.array(z.json()).min(1).max(32)).optional(),
    })
    .optional(),
  beforeUpdate: z
    .strictObject({
      into: identifier,
      fields: z.record(identifier, identifier),
      setting: z.string().min(1).max(96).optional(),
    })
    .optional(),
});

export const DatabaseSchema = z.strictObject({
  schemaVersion: version,
  syncFrom: version.optional(),
  tables: z.array(table).max(64),
  migrations: z.array(migration).max(256).optional(),
  procedures: z.record(entrypoint, entrypoint).optional(),
  migrate: entrypoint.optional(),
  maintenance: entrypoint.optional(),
});

export type DatabaseMigration = z.infer<typeof migration>;
export type MigrationStep = z.infer<typeof step>;
export type MigrationExpression = z.infer<typeof expression>;
export type PluginDatabaseSchema = z.infer<typeof DatabaseSchema>;
type Column = z.infer<typeof column>;
type Table = z.infer<typeof table>;

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error('Database schema: ' + message);
}

function checkDefault(field: Column) {
  const value = field.default;
  if (value == null) return;
  const valid =
    field.type === 'JSON' ||
    (field.type === 'TEXT' && typeof value === 'string' && !value.includes('\0')) ||
    (field.type === 'INTEGER' && (Number.isSafeInteger(value) || typeof value === 'boolean')) ||
    (field.type === 'REAL' && Number.isFinite(value));
  check(valid, 'Invalid default for ' + field.name);
}

function sources(value: MigrationExpression) {
  if ('columns' in value) return value.columns;
  return 'column' in value ? [value.column] : [];
}

function validateTable(t: Table, tables: Map<string, Table>) {
  const fields = new Map(t.columns.map((c) => [c.name, c]));
  check(fields.size === t.columns.length, 'Duplicate column in ' + t.name);
  const has = (name: string) => fields.has(name) || system.includes(name);
  for (const field of t.columns) {
    check(!system.includes(field.name) && !field.primaryKey, 'Core owns ' + field.name);
    checkDefault(field);
  }
  const indexes = new Set(['updated']);
  for (const index of t.indexes ?? []) {
    check(!indexes.has(index.name) && index.columns.every(has), 'Invalid index ' + index.name);
    indexes.add(index.name);
  }
  if (t.search) {
    check(
      !t.search.title ||
        fields.get(t.search.title)?.type === 'TEXT' ||
        system.slice(0, 4).includes(t.search.title),
      'Invalid search title in ' + t.name,
    );
    check(
      !t.search.fields?.length || (t.search.title && t.search.fields.every(has)),
      'Invalid search fields in ' + t.name,
    );
  }
  if (t.derived)
    check(!t.onIndex && !t.onWrite && !t.retention, 'Derived table cannot have hooks or retention');
  if (t.beforeUpdate) {
    const target = tables.get(t.beforeUpdate.into);
    check(
      target && target !== t && Object.keys(t.beforeUpdate.fields).length,
      'Invalid beforeUpdate destination',
    );
    for (const [dest, source] of Object.entries(t.beforeUpdate.fields)) {
      const kind = fields.get(source)?.type ?? (source === 'version' ? 'INTEGER' : 'TEXT');
      check(
        has(source) && target.columns.some((c) => c.name === dest && c.type === kind),
        'Invalid projection ' + dest,
      );
    }
    check(
      target.columns.every(
        (c) => !c.notNull || c.default != null || Object.hasOwn(t.beforeUpdate!.fields, c.name),
      ),
      'Missing projection field',
    );
  }
  if (t.retention) {
    const preserve = t.retention.preserve ?? [];
    for (const name of ['purged_at', 'trash_expires_at']) {
      const col = fields.get(name);
      check(
        col?.type === 'TEXT' && !col.notNull && col.default == null && !preserve.includes(name),
        'Invalid retention field ' + name,
      );
    }
    check(
      !preserve.length ||
        (t.retention.tombstone &&
          preserve.every(
            (name) => fields.has(name) && !['purged_at', 'trash_expires_at'].includes(name),
          )),
      'Invalid retained columns',
    );
    check(
      t.columns.every((c) => !c.notNull || c.default != null || preserve.includes(c.name)),
      'Missing retention default',
    );
  }
  if (t.history) {
    check(!/[\p{Cc}]/u.test(t.history.setting), 'Invalid history setting');
    const field = fields.get(t.history.enabledColumn);
    check(
      field?.type === 'INTEGER' && field.notNull && field.default === 1,
      'Invalid history flag',
    );
  }
  if (t.notification) {
    check(t.notification.title.trim().length > 0, 'Empty notification title');
    const { at, body, advance, filter = {} } = t.notification;
    check(
      [at, body].every((name) => fields.get(name)?.type === 'TEXT') &&
        (!advance || fields.get(advance)?.type === 'INTEGER') &&
        Object.keys(filter).length <= 16 &&
        Object.keys(filter).every(has),
      'Invalid notification fields',
    );
  }
}

function validateHistory(schema: PluginDatabaseSchema) {
  const names = new Map(schema.tables.map((t) => [t.name, new Set(t.columns.map((c) => c.name))]));
  const original = new Set(names.keys());
  const retention = new Set(
    schema.tables.filter((table) => table.retention).map((table) => table.name),
  );
  const retired = new Set<string>();
  const aliases = new Set<string>();
  let next = schema.schemaVersion;
  let count = 0;
  for (const migration of (schema.migrations ?? []).slice().reverse()) {
    check(migration.to === next--, 'Migrations must be consecutive and end at schemaVersion');
    for (const step of migration.steps.slice().reverse()) {
      check(++count <= 512, 'Too many migration steps');
      if (step.op === 'renameTable' || step.op === 'retireTable') {
        const alias = step.op === 'renameTable' ? step.from : step.table;
        check(
          !aliases.has(alias) && !original.has(alias),
          'Cannot reuse a historical table name ' + alias,
        );
        aliases.add(alias);
      }
      if (step.op === 'renameTable') {
        if (retired.delete(step.to)) retired.add(step.from);
        if (retention.delete(step.to)) retention.add(step.from);
        const fields = names.get(step.to);
        check(fields && !names.has(step.from), 'Invalid table rename ' + step.from);
        names.delete(step.to);
        names.set(step.from, fields);
      } else if (step.op === 'retireTable') {
        check(!names.has(step.table), 'Retired table still in use ' + step.table);
        names.set(step.table, new Set());
        retired.add(step.table);
      } else {
        const fields = names.get(step.table);
        check(fields, 'Unknown migration table ' + step.table);
        const writable = (column: string) =>
          !system.includes(column) &&
          !(retention.has(step.table) && ['purged_at', 'trash_expires_at'].includes(column));
        if (step.op === 'renameColumn') {
          check(
            writable(step.from) &&
              writable(step.to) &&
              step.from !== step.to &&
              !fields.has(step.from) &&
              (fields.delete(step.to) || retired.has(step.table)),
            'Invalid column rename ' + step.from,
          );
          fields.add(step.from);
        } else if (step.op === 'retireColumn') {
          check(writable(step.column) && !fields.has(step.column), 'Cannot retire ' + step.column);
          fields.add(step.column);
        } else {
          check(
            writable(step.column) && (retired.has(step.table) || fields.has(step.column)),
            'Cannot migrate ' + step.column,
          );
          for (const source of sources(step.value))
            check(
              retired.has(step.table) || fields.has(source) || system.includes(source),
              'Missing source ' + source,
            );
        }
      }
    }
  }
}

// Sorting object keys permits formatting-only changes without changing the order
// of columns, indexes, or migration steps.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

// Match Core's preflight for empty tables too. A runtime value (for example,
// text that cannot be parsed as an integer) is checked again during migration.
interface Field {
  type: Column['type'] | 'NULL';
  notNull?: boolean;
  assigned?: boolean;
}

function literal(value: unknown): Field {
  if (value == null) return { type: 'NULL', assigned: true };
  let type: Field['type'] = 'JSON';
  if (typeof value === 'string') type = 'TEXT';
  if (typeof value === 'boolean') type = 'INTEGER';
  if (typeof value === 'number') {
    check(!Number.isInteger(value) || Number.isSafeInteger(value), 'Unsafe migration integer');
    type = Number.isInteger(value) ? 'INTEGER' : 'REAL';
  }
  return { type, notNull: true, assigned: true };
}

function combine(a: Field, b: Field): Field {
  let type = a.type;
  if (type === 'NULL') type = b.type;
  else if (b.type !== 'NULL' && type !== b.type) {
    const numeric = (kind: string) => kind === 'INTEGER' || kind === 'REAL';
    type = numeric(type) && numeric(b.type) ? 'REAL' : 'JSON';
  }
  return { type, notNull: Boolean(a.notNull || b.notNull), assigned: true };
}

function output(value: MigrationExpression, columns: Map<string, Field>): Field {
  const input = (name: string): Field => {
    if (system.includes(name)) {
      return { type: name === 'version' ? 'INTEGER' : 'TEXT', notNull: name !== 'deleted_at' };
    }
    const field = columns.get(name);
    check(field, 'Missing migration input ' + name);
    return field;
  };
  switch (value.kind) {
    case 'literal':
      return literal(value.value);
    case 'column': {
      const field = input(value.column);
      return { ...field, type: value.cast ?? field.type, assigned: true };
    }
    case 'coalesce':
      return value.columns.map(input).reduce(combine, literal(value.fallback));
    case 'concat':
    case 'split':
      for (const source of sources(value)) {
        check(
          ['TEXT', 'NULL'].includes(input(source).type),
          'Text input required for ' + value.kind,
        );
      }
      return { type: 'TEXT', notNull: value.kind === 'concat', assigned: true };
  }
}

function fits(old: Field, field: Column): boolean {
  if (field.notNull && !old.notNull) return false;
  return (
    old.type === field.type ||
    Boolean(
      old.assigned &&
      (old.type === 'NULL' ||
        field.type === 'JSON' ||
        (old.type === 'INTEGER' && field.type === 'REAL')),
    )
  );
}

function compare(previous: PluginDatabaseSchema, next: PluginDatabaseSchema) {
  check(next.schemaVersion >= previous.schemaVersion, 'Schema downgrade');
  if (next.schemaVersion === previous.schemaVersion) {
    check(
      canonical(previous) === canonical(next),
      'Increase schemaVersion before changing the schema',
    );
    return;
  }
  const history = next.migrations ?? [];
  check(
    canonical(history.filter((m) => m.to <= previous.schemaVersion)) ===
      canonical(previous.migrations ?? []),
    'Published migration history is immutable',
  );
  const pending = history.filter((m) => m.to > previous.schemaVersion);
  for (const source of previous.tables) {
    let name = source.name;
    const columns = new Map<string, Field>(source.columns.map((c) => [c.name, c]));
    for (const action of pending.flatMap((m) => m.steps)) {
      if (action.op === 'renameTable') {
        if (action.from === name) name = action.to;
      } else if (action.table === name) {
        if (action.op === 'retireTable') {
          name = '';
          break;
        }
        if (action.op === 'retireColumn') columns.delete(action.column);
        if (action.op === 'renameColumn') {
          check(columns.has(action.from) && !columns.has(action.to), 'Invalid rename on ' + name);
          columns.set(action.to, columns.get(action.from)!);
          columns.delete(action.from);
        }
        if (action.op === 'set') {
          const existing = columns.get(action.column);
          const result = output(action.value, columns);
          columns.set(
            action.column,
            action.whenNull && existing ? combine(existing, result) : result,
          );
        }
      }
    }
    if (!name) continue;
    const target = next.tables.find((t) => t.name === name);
    check(target, 'Implicit removal of table ' + name);
    for (const col of target.columns) {
      const old = columns.get(col.name);
      if (old === undefined)
        check(
          !col.notNull || col.default != null,
          'New required column needs a default or backfill: ' + col.name,
        );
      if (old) check(fits(old, col), 'Explicit conversion required: ' + col.name);
      columns.delete(col.name);
    }
    check(!columns.size, 'Implicit removal of columns: ' + [...columns.keys()].join(', '));
  }
}

export function parseDatabaseSchema(input: unknown, previous?: unknown): PluginDatabaseSchema {
  const schema = DatabaseSchema.parse(input);
  check(!schema.syncFrom || schema.syncFrom <= schema.schemaVersion, 'Invalid syncFrom');
  check(Object.keys(schema.procedures ?? {}).length <= 128, 'Too many procedures');
  const tables = new Map(schema.tables.map((t) => [t.name, t]));
  check(tables.size === schema.tables.length, 'Duplicate table');
  for (const table of schema.tables) validateTable(table, tables);
  validateHistory(schema);
  if (previous !== undefined) compare(parseDatabaseSchema(previous), schema);
  return schema;
}
