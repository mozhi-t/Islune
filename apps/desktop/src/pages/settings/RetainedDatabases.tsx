import { useQuery } from '@tanstack/react-query';
import { SettingGroup, SettingRow } from '@islune/ui';
import { call } from '../../services/core';
import { QueryError } from '../../components/QueryState';

interface RetainedDatabase {
  id: string;
  createdAt: string;
  expiresAt: string;
}

export function RetainedDatabases() {
  const retained = useQuery({
    queryKey: ['retained-databases'],
    queryFn: () => call<RetainedDatabase[]>('retained_databases'),
    refetchInterval: 60_000,
  });
  if (!retained.data?.length && !retained.error) return null;
  return (
    <SettingGroup title="迁移保留的旧数据库">
      <QueryError retryVariant="outline" error={retained.error} retry={retained.refetch} />
      {retained.data?.map((database) => {
        const days = Math.ceil((Date.parse(database.expiresAt) - Date.now()) / 86_400_000);
        return (
          <SettingRow
            key={database.id}
            title={new Date(database.createdAt).toLocaleString('zh-CN')}
            description={days > 1 ? `还有 ${days} 天自动删除` : '将在 1 天内自动删除'}
          />
        );
      })}
    </SettingGroup>
  );
}
