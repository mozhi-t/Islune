import { useMemo, useState } from 'react';
import { Button } from '@islune/ui';
import { text, type Row } from '../../services/core';
import { TaskDropZone } from './TaskPlacement';
import { CalendarTask } from './TaskCalendarEntry';
import { weekdayLabel } from './task-model';
import { calendarLabelsOn } from './task-festivals';
import { useTaskHolidays } from './task-holidays';

export function TaskMonth({
  weeks,
  days,
  month,
  today,
  categories,
  create,
  edit,
  toggle,
}: {
  weeks: string[][];
  days: Map<string, Row[]>;
  month: string;
  today: string;
  categories: Row[];
  create: (date: string) => void;
  edit: (row: Row) => void;
  toggle: (row: Row) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const dates = useMemo(() => weeks.flat(), [weeks]);
  const labels = useMemo(
    () => new Map(dates.map((date) => [date, calendarLabelsOn(date)])),
    [dates],
  );
  const holidays = useTaskHolidays(dates);
  const colors = new Map(categories.map((category) => [category.id, text(category, 'color')]));
  return (
    <table className="task-month" aria-label="任务月历">
      <thead>
        <tr>
          {(weeks[0] ?? []).map(weekdayLabel).map((day) => (
            <th key={day} scope="col">
              {day}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {weeks.map((week) => (
          <tr key={week[0]}>
            {week.map((date) => {
              const rows = days.get(date) ?? [];
              const { festivals, term } = labels.get(date)!;
              const holiday = holidays.get(date);
              const solarTerm = term === '清明' ? '' : term;
              const festivalText = festivals.join('、');
              const holidayLabel = holiday?.isOffDay ? '放假' : '调休上班';
              const showAll = expanded.has(date);
              return (
                <TaskDropZone
                  as="td"
                  key={date}
                  target={{ date }}
                  className="task-month-day"
                  data-date={date}
                  data-outside-month={!date.startsWith(month) || undefined}
                >
                  <div
                    className="task-month-date"
                    data-stacked={festivals.length + Number(!!solarTerm) > 1 || undefined}
                  >
                    <Button
                      variant="ghost"
                      className="task-month-day-number"
                      aria-current={date === today ? 'date' : undefined}
                      aria-label={`新建 ${date} 的任务`}
                      onClick={() => create(date)}
                    >
                      {Number(date.slice(-2))}
                    </Button>
                    {(festivalText || solarTerm) && (
                      <span
                        className="task-month-labels"
                        title={[festivalText, solarTerm].filter(Boolean).join(' · ')}
                      >
                        {festivalText && (
                          <span className="task-month-festival">{festivalText}</span>
                        )}
                        {festivalText && solarTerm && ' · '}
                        {solarTerm && <span className="task-month-term">{solarTerm}</span>}
                      </span>
                    )}
                    {holiday && (
                      <span
                        className="task-month-holiday"
                        data-holiday={holiday.isOffDay ? 'off' : 'work'}
                        title={holidayLabel}
                      >
                        <span aria-hidden="true">{holiday.isOffDay ? '休' : '班'}</span>
                        <span className="sr-only">{holidayLabel}</span>
                      </span>
                    )}
                  </div>
                  {(showAll ? rows : rows.slice(0, 3)).map((row) => (
                    <CalendarTask
                      draggable
                      key={row.id}
                      row={row}
                      color={colors.get(text(row, 'project_id'))}
                      edit={edit}
                      toggle={toggle}
                    />
                  ))}
                  {rows.length > 3 && (
                    <Button
                      variant="ghost"
                      className="task-month-more"
                      aria-expanded={showAll}
                      aria-label={`${date} ${showAll ? '收起任务' : `还有 ${rows.length - 3} 项`}`}
                      onClick={() =>
                        setExpanded((previous) => {
                          const next = new Set(previous);
                          if (showAll) next.delete(date);
                          else next.add(date);
                          return next;
                        })
                      }
                    >
                      {showAll ? '收起' : `还有 ${rows.length - 3} 项`}
                    </Button>
                  )}
                </TaskDropZone>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
