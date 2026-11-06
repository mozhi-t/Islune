import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
} from '@dnd-kit/core';
import { GripVertical } from 'lucide-react';
import { text, type Row } from '../../services/core';
import type { Priority } from './task-model';

export type Placement = { date: string } | { priority: Priority };

export function TaskPlacement({
  children,
  move,
}: {
  children: ReactNode;
  move: (row: Row, target: Placement) => void;
}) {
  const source = useRef<Row | null>(null);
  const [preview, setPreview] = useState('');
  const pointer = useSensor(PointerSensor, { activationConstraint: { distance: 6 } });
  function reset() {
    source.current = null;
    setPreview('');
  }
  return (
    <DndContext
      sensors={[pointer]}
      collisionDetection={pointerWithin}
      onDragStart={({ active }) => {
        source.current = active.data.current?.row ?? null;
        if (source.current) setPreview(text(source.current, 'title'));
      }}
      onDragCancel={reset}
      onDragEnd={({ over }) => {
        const row = source.current;
        const target = over?.data.current?.target as Placement | undefined;
        reset();
        if (row && target) move(row, target);
      }}
    >
      {children}
      {createPortal(
        <DragOverlay dropAnimation={null}>
          {preview && <div className="task-drag-preview">{preview}</div>}
        </DragOverlay>,
        document.body,
      )}
    </DndContext>
  );
}

export function TaskDropZone({
  target,
  as: Element = 'div',
  ...props
}: ComponentProps<'div'> & { target: Placement; as?: 'div' | 'td' }) {
  const id = 'date' in target ? `date:${target.date}` : `priority:${target.priority}`;
  const { setNodeRef, isOver } = useDroppable({ id, data: { target } });
  return <Element {...props} ref={setNodeRef} data-drop-over={isOver || undefined} />;
}

export function useTaskDrag(row: Row, disabled = false) {
  return useDraggable({ id: row.id, data: { row }, disabled });
}

export function TaskPriorityGrip({ row }: { row: Row }) {
  const { setNodeRef, listeners, isDragging } = useTaskDrag(row);
  return (
    <span
      ref={setNodeRef}
      {...listeners}
      className="task-priority-grip"
      data-dragging={isDragging || undefined}
      title="拖动更改优先级"
      aria-hidden="true"
    >
      <GripVertical size={14} />
    </span>
  );
}
