import { Button, type ButtonProps } from './button';

export function QueryError({
  error,
  retry,
  retryVariant,
}: {
  error: Error | null;
  retry: () => unknown;
  retryVariant?: ButtonProps['variant'];
}) {
  return error ? (
    <div className="error-panel">
      <strong>暂时无法读取数据</strong>
      <p>{error.message}</p>
      <Button variant={retryVariant} onClick={() => retry()}>
        重试
      </Button>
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
