import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseDatabaseSchema,
  type PluginDatabaseSchema,
} from '../packages/plugin-protocol/src/database';

const v1: PluginDatabaseSchema = {
  schemaVersion: 1,
  tables: [
    {
      name: 'people',
      columns: [
        { name: 'name', type: 'TEXT' },
        { name: 'age', type: 'TEXT' },
      ],
    },
  ],
};
const v2: PluginDatabaseSchema = {
  schemaVersion: 2,
  syncFrom: 1,
  tables: [
    {
      name: 'contacts',
      columns: [
        { name: 'full_name', type: 'TEXT' },
        { name: 'age', type: 'INTEGER', notNull: true, default: 0 },
      ],
      indexes: [{ name: 'by_name', columns: ['full_name', 'id'] }],
    },
  ],
  migrations: [
    {
      to: 2,
      steps: [
        { op: 'renameTable', from: 'people', to: 'contacts' },
        { op: 'renameColumn', table: 'contacts', from: 'name', to: 'full_name' },
        {
          op: 'set',
          table: 'contacts',
          column: 'age',
          value: { kind: 'column', column: 'age', cast: 'INTEGER' },
        },
        {
          op: 'set',
          table: 'contacts',
          column: 'age',
          whenNull: true,
          value: { kind: 'literal', value: 0 },
        },
      ],
    },
  ],
};
describe('package database contract', () => {
  it('validates the documented cross-version upgrade with its published baseline', () => {
    const guide = readFileSync('docs/plugin-development/migrations.md', 'utf8');
    const [previous, current] = [...guide.matchAll(/```json\s*([\s\S]*?)```/g)].map((match) =>
      JSON.parse(match[1]),
    );
    expect(parseDatabaseSchema(current, previous).schemaVersion).toBe(3);
  });

  it('accepts a fresh install, ordinary upgrade, and append-only history', () => {
    expect(parseDatabaseSchema(v2)).toEqual(v2);
    expect(parseDatabaseSchema(v2, v1)).toEqual(v2);
    const v3 = { ...v2, schemaVersion: 3, migrations: [...v2.migrations!, { to: 3, steps: [] }] };
    expect(parseDatabaseSchema(v3, v1)).toEqual(v3);
    expect(parseDatabaseSchema(v3, v2)).toEqual(v3);
    expect(() => parseDatabaseSchema({ ...v3, migrations: [{ to: 3, steps: [] }] }, v2)).toThrow(
      /immutable/,
    );
    expect(() => parseDatabaseSchema({ ...v3, schemaVersion: 4 })).toThrow(/consecutive/);
    expect(() => parseDatabaseSchema(v1, v2)).toThrow(/downgrade/);
  });
  it('rejects wrong output types and nullable conversions without backfills', () => {
    const invalid = structuredClone(v2);
    const steps = invalid.migrations![0].steps;
    const cast = steps[2];
    const fill = steps[3];
    if (cast.op !== 'set' || fill.op !== 'set') throw new Error('Expected two assignments');
    cast.value = { kind: 'column', column: 'age' };
    expect(() => parseDatabaseSchema(invalid, v1)).toThrow(/conversion/);
    cast.value = { kind: 'column', column: 'age', cast: 'INTEGER' };
    fill.value = { kind: 'literal', value: 'invalid' };
    expect(() => parseDatabaseSchema(invalid, v1)).toThrow(/conversion/);
    steps.pop();
    expect(() => parseDatabaseSchema(invalid, v1)).toThrow(/conversion/);
    steps.push({ ...fill, value: { kind: 'coalesce', columns: ['age'], fallback: 0 } });
    expect(parseDatabaseSchema(invalid, v1)).toEqual(invalid);
  });
  it('rejects implicit drops, unsafe conversions and missing required values before packaging', () => {
    const columns = v1.tables[0].columns;
    const alter = (fields: typeof columns) =>
      parseDatabaseSchema(
        {
          schemaVersion: 2,
          tables: [{ name: 'people', columns: fields }],
        },
        v1,
      );
    expect(() => alter([columns[0]])).toThrow(/removal/);
    expect(() => alter([{ ...columns[0], type: 'REAL' }, columns[1]])).toThrow(/conversion/);
    expect(() => alter([{ ...columns[0], notNull: true }, columns[1]])).toThrow(/conversion/);
    expect(() => alter([...columns, { name: 'flag', type: 'TEXT', notNull: true }])).toThrow(
      /backfill/,
    );
    expect(() => parseDatabaseSchema({ ...v1, tables: [] }, v1)).toThrow(/Increase/);
    expect(() => parseDatabaseSchema({ schemaVersion: 2, tables: [] }, v1)).toThrow(/removal/);
  });
  it('refuses unsupported steps, host fields, injection and undeclared sources', () => {
    const set = {
      op: 'set',
      table: 'contacts',
      column: 'age',
      value: { kind: 'literal', value: 0 },
    };
    for (const action of [
      { ...set, column: 'id' },
      { ...set, column: 'version' },
      { ...set, table: 'core_settings' },
      { ...set, value: { kind: 'column', column: 'missing' } },
      { ...set, value: { kind: 'sql', sql: 'DROP TABLE x' } },
      { op: 'renameTable', from: 'bad.name', to: 'contacts' },
      { op: 'retireColumn', table: 'contacts', column: 'updated_at' },
      { op: 'retireTable', table: 'contacts' },
      { op: 'raw', sql: 'SELECT 1' },
    ])
      expect(() =>
        parseDatabaseSchema({ ...v2, migrations: [{ to: 2, steps: [action] }] }),
      ).toThrow();
    for (const column of [
      { name: 'id', type: 'TEXT' },
      { name: 'age', type: 'INTEGER', default: 'zero' },
      { name: 'first;drop', type: 'TEXT' },
      { name: 'amount', type: 'REAL', default: false },
    ])
      expect(() =>
        parseDatabaseSchema({ schemaVersion: 1, tables: [{ name: 'people', columns: [column] }] }),
      ).toThrow();
  });
  it('checks the previous release before build or pack, even without WASM', () => {
    const dir = mkdtempSync(join(tmpdir(), 'islune-check-schema-'));
    try {
      const write = (file: string, value: unknown) =>
        writeFileSync(join(dir, file), JSON.stringify(value));
      const run = (command: string, ...options: string[]) =>
        spawnSync(
          process.execPath,
          [resolve('packages/plugin-cli/src/cli.mjs'), command, dir, ...options],
          { encoding: 'utf8' },
        );
      const manifest = {
        id: 'org.example.contacts',
        name: 'Contacts',
        dbNamespace: 'contacts',
        version: '1.1.0',
        systemVersion: '1.1',
        apiVersion: '1.x',
        permissions: ['storage.own'],
        entrypoints: { wasm: 'engine.wasm' },
        contributes: {},
      };
      mkdirSync(join(dir, 'database'));
      write('manifest.json', manifest);
      write('database/schema.json', v2);
      write('database/schema.previous.json', v1);
      const ok = run('check-schema');
      expect(ok.status, ok.stderr).toBe(0);
      write('manifest.json', { ...manifest, systemVersion: '1.0' });
      expect(run('check-schema').stderr).toContain('systemVersion 1.1');
      write('manifest.json', manifest);
      write('newer.json', { ...v1, schemaVersion: 3 });
      expect(run('check-schema', '--previous-schema', join(dir, 'newer.json')).stderr).toContain(
        'downgrade',
      );
      const historical = structuredClone(v2);
      historical.migrations![0].steps.push({ op: 'retireTable', table: 't'.repeat(64) });
      write('database/schema.json', historical);
      expect(run('check-schema').stderr).toContain('oversized physical table');
      write('database/schema.json', {
        ...v1,
        schemaVersion: 2,
        procedures: { upgradeRecord: 'upgrade_record' },
      });
      expect(run('check-schema').stderr).toContain('upgradeRecord requires migrations');
      write('database/schema.json', { schemaVersion: 2, tables: [] });
      for (const command of ['build', 'validate', 'pack']) {
        const result = run(command);
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain('Implicit removal');
      }
      expect(readFileSync(join(dir, 'database/schema.previous.json'), 'utf8')).toEqual(
        JSON.stringify(v1),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
});

it('keeps the SQL ledger append-only and registered in numeric order', async () => {
  const { readdirSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const path = resolve('apps/desktop/src-tauri/src/core/database/migrations');
  const files = readdirSync(path)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const registry = readFileSync(join(path, 'mod.rs'), 'utf8');
  expect(Array.from(registry.matchAll(/include_str!\("(\d+\.sql)"\)/g), (m) => m[1])).toEqual(
    files,
  );
  expect(files).toEqual(files.map((_, i) => String(i + 1).padStart(3, '0') + '.sql'));
  const sql = readFileSync(join(path, files[0]), 'utf8').replaceAll('\r\n', '\n');
  // Exact CORE_SCHEMA extracted from v0.1.1-beta.1 and v0.1.1-beta.2.
  expect(createHash('sha256').update(sql).digest('hex')).toBe(
    'ad967276cc5aa3a1df63781a8b41fa0bbdfa873be26b996b2753591e46968571',
  );
});
