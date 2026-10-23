import { Button, Empty } from '@islune/ui';
export function QueryError({ error, retry }: { error: Error | null; retry: () => unknown }) {
  return error ? (
    <div className="error-panel">
      <strong>暂时无法读取数据</strong>
      <p>{error.message}</p>
      <Button onClick={() => retry()}>重试</Button>
    </div>
  ) : null;
}
export function Loading() {
  return (
    <div className="loading-skeleton">
      <span />
      <span />
      <span />
    </div>
  );
}
export { Empty };
