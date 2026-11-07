import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { db } from '../services/core';
import { useAppStore } from '../stores/app';
import { readAllRows } from '../services/pagination';

export function useRecords(
  plugin: string,
  table: string,
  options: Record<string, unknown> = {},
  enabled = true,
) {
  const client = useQueryClient();
  const notify = useAppStore((s) => s.notify);
  const query = useQuery({
    queryKey: ['records', plugin, table, options],
    enabled,
    queryFn: ({ signal }) =>
      options.limit !== undefined
        ? db.select(plugin, table, options)
        : readAllRows(
            (offset, limit) => db.select(plugin, table, { ...options, offset, limit }),
            signal,
          ),
  });
  const finish = () => {
    void client.invalidateQueries({ queryKey: ['records'] });
    void client.invalidateQueries({ queryKey: ['search'] });
  };
  const onError = (e: Error) => notify(e.message, 'error');
  const insert = useMutation({
    mutationFn: (values: Record<string, unknown>) => db.insert(plugin, table, values),
    onSuccess: finish,
    onError,
  });
  const update = useMutation({
    mutationFn: ({ id, values }: { id: string; values: Record<string, unknown> }) =>
      db.update(plugin, table, id, values),
    onSuccess: finish,
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => db.remove(plugin, table, id),
    onSuccess: finish,
    onError,
  });
  return { ...query, rows: query.data ?? [], insert, update, remove };
}
