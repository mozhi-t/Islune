import {
  Calendar,
  DateField,
  DatePicker,
  TimeField,
  Label,
  Description,
  Button,
  parseDate,
  parseTime,
} from '@islune/ui';
import { X } from 'lucide-react';

export function TaskDatePicker({
  value,
  onChange,
  today,
  label = '日期',
  clearLabel = '清空日期',
  selectTodayOnOpen = true,
}: {
  value: string;
  onChange: (value: string) => void;
  today: string;
  label?: string;
  clearLabel?: string;
  selectTodayOnOpen?: boolean;
}) {
  return (
    <DatePicker
      value={value ? parseDate(value) : null}
      onChange={(date) => onChange(date?.toString() ?? '')}
      onOpenChange={(open) => {
        if (open && !value && selectTodayOnOpen) onChange(today);
      }}
      className="task-date-picker"
    >
      <Label>{label}</Label>
      <DateField.Group fullWidth variant="secondary">
        <DateField.Input>{(segment) => <DateField.Segment segment={segment} />}</DateField.Input>
        <DateField.Suffix>
          {value && (
            <Button
              slot={null}
              variant="ghost"
              className="task-date-clear"
              aria-label={clearLabel}
              onClick={() => onChange('')}
            >
              <X size={14} />
            </Button>
          )}
          <DatePicker.Trigger aria-label={label === '日期' ? '选择任务日期' : `选择${label}`}>
            <DatePicker.TriggerIndicator />
          </DatePicker.Trigger>
        </DateField.Suffix>
      </DateField.Group>
      {!value && <Description>无日期</Description>}
      <DatePicker.Popover>
        <Calendar aria-label={label === '日期' ? '任务日期' : label}>
          <Calendar.Header>
            <Calendar.YearPickerTrigger>
              <Calendar.YearPickerTriggerHeading />
              <Calendar.YearPickerTriggerIndicator />
            </Calendar.YearPickerTrigger>
            <Calendar.NavButton slot="previous" aria-label="上个月" />
            <Calendar.NavButton slot="next" aria-label="下个月" />
          </Calendar.Header>
          <Calendar.Grid>
            <Calendar.GridHeader>
              {(day) => <Calendar.HeaderCell>{day}</Calendar.HeaderCell>}
            </Calendar.GridHeader>
            <Calendar.GridBody>{(date) => <Calendar.Cell date={date} />}</Calendar.GridBody>
          </Calendar.Grid>
          <Calendar.YearPickerGrid>
            <Calendar.YearPickerGridBody>
              {({ year }) => <Calendar.YearPickerCell year={year} />}
            </Calendar.YearPickerGridBody>
          </Calendar.YearPickerGrid>
        </Calendar>
      </DatePicker.Popover>
    </DatePicker>
  );
}

export function TaskTimeField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <TimeField
      value={value ? parseTime(value) : null}
      onChange={(time) => onChange(time?.toString().slice(0, 5) ?? '')}
      hourCycle={24}
      granularity="minute"
      className="task-time-field"
    >
      <Label>时间（可选）</Label>
      <TimeField.Group fullWidth variant="secondary">
        <TimeField.Input>{(segment) => <TimeField.Segment segment={segment} />}</TimeField.Input>
        {value && (
          <TimeField.Suffix>
            <Button
              slot={null}
              variant="ghost"
              className="task-date-clear"
              aria-label="清空时间"
              onClick={() => onChange('')}
            >
              <X size={14} />
            </Button>
          </TimeField.Suffix>
        )}
      </TimeField.Group>
    </TimeField>
  );
}
