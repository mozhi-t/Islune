import type { CSSProperties } from 'react';
import { Button, Checkbox } from '@islune/ui';
import { number, text, type Row } from '../../services/core';
import { useTaskDrag } from './TaskPlacement';

type CalendarTaskProps = {
  row: Row;
  color?: string;
  edit: (row: Row) => void;
  toggle: (row: Row) => void;
  draggable?: boolean;
  showTime?: boolean;
  showTitleHint?: boolean;
};

export function CalendarTask(props: CalendarTaskProps) {
  return props.draggable ? <DraggableCalendarTask {...props} /> : <CalendarTaskCard {...props} />;
}

function DraggableCalendarTask(props: CalendarTaskProps) {
  const completed = !!number(props.row, 'completed');
  const drag = useTaskDrag(props.row, completed);
  return <CalendarTaskCard {...props} drag={completed ? undefined : drag} />;
}

function CalendarTaskCard({
  row,
  color,
  edit,
  toggle,
  showTime = true,
  showTitleHint = true,
  drag,
}: CalendarTaskProps & { drag?: ReturnType<typeof useTaskDrag> }) {
  const completed = !!number(row, 'completed');
  const title = text(row, 'title');
  const time = text(row, 'due_time');
  return (
    <div
      className="task-month-entry"
      data-completed={completed || undefined}
      data-draggable={!!drag || undefined}
      data-dragging={drag?.isDragging || undefined}
      data-task-id={row.id}
      style={color ? ({ '--task-month-color': color } as CSSProperties) : undefined}
    >
      <Checkbox
        className="task-month-checkbox"
        aria-label={`${completed ? '标记未完成' : '完成'} ${title}`}
        checked={completed}
        onChange={() => toggle(row)}
      />
      <Button
        ref={drag?.setNodeRef}
        {...drag?.listeners}
        className="task-month-entry-title"
        variant="ghost"
        title={showTitleHint ? title : undefined}
        onClick={() => edit(row)}
      >
        <span>{title}</span>
        {showTime && time && <time dateTime={time}>{time}</time>}
      </Button>
    </div>
  );
}
