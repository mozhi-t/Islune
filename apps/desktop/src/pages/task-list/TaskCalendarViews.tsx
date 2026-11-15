import { Button } from '@islune/ui';
import { number, text, type Row } from '../../services/core';
import { CalendarTask } from './TaskCalendarEntry';
import { weekdayLabel } from './task-model';

type CalendarTasksProps = {
  days: Map<string, Row[]>;
  categories: Row[];
  edit: (row: Row) => void;
  toggle: (row: Row) => void;
};

export function TaskYear({
  months,
  days,
  today,
  openDate,
}: {
  months: string[][][];
  days: Map<string, Row[]>;
  today: string;
  openDate: (date: string) => void;
}) {
  return (
    <div
      className="task-year"
      onClick={(event) => {
        if (!(event.target instanceof Element)) return;
        const date = event.target.closest<HTMLButtonElement>('button[data-date]')?.dataset.date;
        if (date) openDate(date);
      }}
    >
      {months.map((weeks, index) => {
        const month = String(index + 1).padStart(2, '0');
        return (
          <table key={month} className="task-year-month">
            <caption>{index + 1}月</caption>
            <thead>
              <tr>
                {(weeks[0] ?? []).map(weekdayLabel).map((day) => (
                  <th key={day} scope="col">
                    {day.slice(1)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((week) => (
                <tr key={week[0]}>
                  {week.map((date) => {
                    const inMonth = date.slice(5, 7) === month;
                    const count = days.get(date)?.length ?? 0;
                    const label = `${date}，${count} 项任务`;
                    return (
                      <td key={date}>
                        {inMonth ? (
                          <button
                            type="button"
                            className="task-year-day"
                            data-date={date}
                            data-density={Math.min(count, 3)}
                            aria-label={label}
                            aria-current={date === today ? 'date' : undefined}
                            title={label}
                          >
                            {Number(date.slice(8))}
                          </button>
                        ) : (
                          <span className="task-year-outside" aria-hidden="true">
                            {Number(date.slice(8))}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </div>
  );
}

export function TaskWeek({
  week,
  days,
  today,
  categories,
  create,
  edit,
  toggle,
}: CalendarTasksProps & { week: string[]; today: string; create: (date: string) => void }) {
  const colors = new Map(categories.map((category) => [category.id, text(category, 'color')]));
  const slots = new Map<string, Row[][]>();
  let first = 8;
  let last = 20;
  for (const date of week) {
    const hours = Array.from({ length: 25 }, () => [] as Row[]);
    slots.set(date, hours);
    for (const row of days.get(date) ?? []) {
      const time = text(row, 'due_time');
      const hour = Number(time.slice(0, 2));
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
        hours[24].push(row);
      } else {
        hours[hour].push(row);
        first = Math.min(first, hour);
        last = Math.max(last, hour);
      }
    }
  }
  const hours = [24, ...Array.from({ length: last - first + 1 }, (_, index) => first + index)];
  return (
    <div className="task-week-scroll">
      <table className="task-week" aria-label="任务周历">
        <thead>
          <tr>
            <th scope="col" className="task-week-time">
              时间
            </th>
            {week.map((date) => (
              <th key={date} scope="col">
                <Button
                  variant="ghost"
                  aria-label={`新建 ${date} 的任务`}
                  aria-current={date === today ? 'date' : undefined}
                  onClick={() => create(date)}
                >
                  {weekdayLabel(date)} {Number(date.slice(8))}
                </Button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {hours.map((hour) => (
            <tr key={hour}>
              <th scope="row" className="task-week-time">
                {hour === 24 ? '未设时间' : `${String(hour).padStart(2, '0')}:00`}
              </th>
              {week.map((date) => (
                <td key={date} data-date={date} data-hour={hour}>
                  {slots.get(date)?.[hour].map((row) => (
                    <CalendarTask
                      key={row.id}
                      row={row}
                      color={colors.get(text(row, 'project_id'))}
                      edit={edit}
                      toggle={toggle}
                    />
                  ))}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const agendaDate = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'UTC',
  day: 'numeric',
  weekday: 'short',
});

export function TaskAgenda({
  month,
  today,
  days,
  categories,
  edit,
  toggle,
}: CalendarTasksProps & { month: string; today: string }) {
  const colors = new Map(categories.map((category) => [category.id, text(category, 'color')]));
  const scheduled = [...days].filter(([date, rows]) => date.startsWith(month) && rows.length > 0);
  if (!scheduled.length) return <p className="empty">这个月暂无日程</p>;
  return (
    <div className="task-agenda" aria-label="任务日程">
      {scheduled.map(([date, rows]) => {
        const ordered = [...rows].sort((a, b) =>
          text(a, 'due_time').localeCompare(text(b, 'due_time')),
        );
        return (
          <section key={date} className="task-agenda-day" data-date={date}>
            <h2 aria-current={date === today ? 'date' : undefined}>
              <time dateTime={date}>{agendaDate.format(new Date(`${date}T12:00:00Z`))}</time>
            </h2>
            <ol className="task-agenda-entries">
              {ordered.map((row) => (
                <li
                  key={row.id}
                  data-priority={number(row, 'completed') ? 0 : number(row, 'priority')}
                >
                  <span className="task-agenda-time">{text(row, 'due_time') || '未设时间'}</span>
                  <CalendarTask
                    row={row}
                    color={colors.get(text(row, 'project_id'))}
                    edit={edit}
                    toggle={toggle}
                    showTime={false}
                    showTitleHint={false}
                  />
                </li>
              ))}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
