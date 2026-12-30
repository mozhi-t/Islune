import { input, output, wasmTransport } from './transport';
import { PluginApiError } from './error';
import type { Json, DatabaseQuery } from './index';

export type DataRow = Record<string, Json>;
export type LocalWrite = {
  table: string;
  operation: 'insert' | 'update' | 'delete' | 'restore' | 'purge';
  id?: string;
  values?: DataRow;
  expectedVersion?: number;
  context?: Json;
  includeDeleted?: boolean;
};
export type Change = {
  table: string;
  id: string;
  operation: 'insert' | 'update' | 'delete' | 'restore' | 'merge';
  before?: DataRow;
  values: DataRow;
  context?: Json;
  now: string;
};

export function transactionContext(transport: (raw: string) => string = wasmTransport) {
  let seq = 0;
  function call<T>(operation: string, payload: unknown): T {
    const requestId = String(++seq);
    const response = JSON.parse(
      transport(JSON.stringify({ apiVersion: '1.x', requestId, operation, payload })),
    );
    if (!response.ok || response.requestId !== requestId)
      throw new PluginApiError(
        response.error?.code ?? 'DATABASE_ERROR',
        response.error?.message ?? 'Invalid transaction result',
      );
    return response.data as T;
  }
  function select<T = DataRow>(
    table: string,
    query: Omit<DatabaseQuery, 'table'> & { includeDeleted?: boolean } = {},
  ): T[] {
    return call('database.select', { ...query, table });
  }
  function scan<T = DataRow>(table: string, query: Parameters<typeof select>[1] = {}): T[] {
    const result: T[] = [];
    for (let offset = 0; ; offset += 250) {
      const page = select<T>(table, { ...query, limit: 250, offset, orderBy: 'id' });
      result.push(...page);
      if (page.length < 250) return result;
    }
  }
  function write(steps: LocalWrite[]) {
    for (let i = 0; i < steps.length; i += 128) call('database.write', steps.slice(i, i + 128));
  }
  return {
    select,
    scan,
    write,
    setting: <T = Json>(key: string) => call<T>('settings.get', { key }),
    newId: () => call<string>('id.new', {}),
    local: <T = Json>(bucket: string) => call<Record<string, T>>('local.read', { bucket }),
    merge: (bucket: string, entries: DataRow) => call('local.merge', { bucket, entries }),
    upsert: (table: string, rows: DataRow[]) => call('derived.upsert', { table, rows }),
    replace: (table: string, field: string, key: string, rows: DataRow[]) =>
      call('derived.replace', { table, field, key, rows }),
    hash: (value: string) => call<string>('hash', { value }),
    occurrences: (params: DataRow) =>
      call<{ date: string; time: string; at: string }[]>('time.occurrences', params),
  };
}
export type TransactionContext = ReturnType<typeof transactionContext>;

export function procedure<T>(body: (tx: TransactionContext, event: T) => unknown) {
  try {
    const data = body(transactionContext(), input<T>());
    output({ ok: true, data: (data ?? null) as Json });
  } catch (error) {
    output({
      ok: false,
      code: error instanceof PluginApiError ? error.code : 'INVALID_ARGUMENT',
      message: error instanceof Error ? error.message : 'Invalid input',
    });
  }
}

/** Input of the top-level migrate entrypoint inside the host transaction. */
export type MigrationEvent = {
  previousVersion: number;
  version: number;
  timezone: string | null;
  now: string;
};

export type UpgradeContext = Pick<
  TransactionContext,
  'select' | 'scan' | 'setting' | 'local' | 'hash' | 'occurrences'
>;
export type UpgradeRecord = {
  previousVersion: number;
  table: string;
  row: Readonly<DataRow>;
};

/** Return only the business fields to patch. Core controls identity and revisions. */
export function upgradeRecord(body: (tx: UpgradeContext, event: UpgradeRecord) => DataRow | null) {
  procedure<{ payload: UpgradeRecord }>((tx, { payload }) => body(tx, payload));
}
