import { Skeleton } from '@islune/ui';

export function NoteBodySkeleton() {
  return (
    <div className="notes-body-skeleton skeleton--shimmer" aria-hidden="true">
      <Skeleton animationType="none" />
      <Skeleton animationType="none" />
      <Skeleton animationType="none" />
      <Skeleton animationType="none" />
    </div>
  );
}
