import { useState } from 'react';
import {
  Button,
  Checkbox,
  CheckboxGroup,
  Dialog,
  DialogFooter,
  Field,
  Input,
  Label,
  SettingGroup,
  SettingRow,
  TimePicker,
  Toggle,
} from '@islune/ui';
import { Plus } from 'lucide-react';
import type {
  DisturbSchedule,
  NotificationPreferences,
} from '../../services/notification-preferences';

const weekdays = [
  [1, '周一'],
  [2, '周二'],
  [3, '周三'],
  [4, '周四'],
  [5, '周五'],
  [6, '周六'],
  [0, '周日'],
] as const;

function scheduleDescription(schedule: DisturbSchedule) {
  const days = weekdays.filter(([day]) => schedule.days.includes(day));
  const repeats =
    days.length === weekdays.length ? '每天' : days.map(([, name]) => name).join('、');
  const end = schedule.end <= schedule.start ? `次日 ${schedule.end}` : schedule.end;
  return `${repeats} · ${schedule.start}–${end}`;
}

export function AutomaticDisturbSettings({
  enabled,
  schedules,
  disabled,
  onChange,
}: {
  enabled: boolean;
  schedules: DisturbSchedule[];
  disabled: boolean;
  onChange: (patch: NotificationPreferences) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<DisturbSchedule | null>(null);
  const existing = draft && schedules.some((schedule) => schedule.id === draft.id);

  function add() {
    setDraft({
      id: crypto.randomUUID(),
      name: '',
      start: '22:00',
      end: '07:00',
      days: weekdays.map(([day]) => day),
      enabled: true,
    });
  }

  function update(schedule: DisturbSchedule | null, id: string) {
    const others = schedules.filter((item) => item.id !== id);
    const next = !schedule
      ? others
      : schedules.some((item) => item.id === id)
        ? schedules.map((item) => (item.id === id ? schedule : item))
        : [...schedules, schedule];
    return onChange({ disturbSchedules: next });
  }

  return (
    <SettingGroup
      title="自动勿扰"
      action={
        <Button variant="outline" disabled={disabled} onClick={add}>
          <Plus size={15} aria-hidden="true" /> 添加时段
        </Button>
      }
    >
      <SettingRow
        id="setting-automatic-disturb"
        title="按时段开启"
        description="在已启用的时段内自动开启勿扰模式"
      >
        <Toggle
          checked={enabled}
          disabled={disabled}
          onChange={(automaticDoNotDisturb) => onChange({ automaticDoNotDisturb })}
        />
      </SettingRow>
      {schedules.map((schedule) => (
        <SettingRow
          key={schedule.id}
          title={schedule.name}
          description={scheduleDescription(schedule)}
        >
          <div className="disturb-schedule-actions">
            <Toggle
              checked={schedule.enabled}
              disabled={disabled}
              onChange={(enabled) => update({ ...schedule, enabled }, schedule.id)}
            />
            <Button
              variant="outline"
              disabled={disabled}
              aria-label={`编辑${schedule.name}`}
              onClick={() => setDraft({ ...schedule })}
            >
              编辑
            </Button>
            <Button
              variant="outline"
              outlineTone="danger"
              disabled={disabled}
              aria-label={`删除${schedule.name}`}
              onClick={() => void update(null, schedule.id)}
            >
              删除
            </Button>
          </div>
        </SettingRow>
      ))}
      {draft && (
        <Dialog
          closeButtonVariant="outline"
          open
          title={existing ? '编辑勿扰时段' : '添加勿扰时段'}
          onOpenChange={(open) => {
            if (!open && !disabled) setDraft(null);
          }}
        >
          <form
            className="form-grid disturb-schedule-form"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!draft.name.trim() || !draft.start || !draft.end || !draft.days.length) return;
              if (await update({ ...draft, name: draft.name.trim() }, draft.id)) setDraft(null);
            }}
          >
            <Field label="名称">
              <Input
                autoFocus
                maxLength={80}
                required
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </Field>
            <div className="disturb-schedule-times">
              {(['start', 'end'] as const).map((field) => (
                <TimePicker
                  key={field}
                  label={field === 'start' ? '开始时间' : '结束时间'}
                  value={draft[field]}
                  onChange={(time) => setDraft((prev) => prev && { ...prev, [field]: time })}
                  units={['hour', 'minute']}
                  mode="system"
                  disabled={disabled}
                  required
                />
              ))}
            </div>
            {draft.start && draft.end && draft.end <= draft.start && (
              <p className="disturb-next-day">结束时间为次日 {draft.end}。</p>
            )}
            <CheckboxGroup
              aria-label="重复星期"
              value={draft.days.map(String)}
              onChange={(days) => setDraft({ ...draft, days: days.map(Number) })}
            >
              <Label>重复星期</Label>
              <div className="disturb-weekdays">
                {weekdays.map(([day, name]) => (
                  <Checkbox key={day} value={String(day)}>
                    {name}
                  </Checkbox>
                ))}
              </div>
            </CheckboxGroup>
            <DialogFooter>
              <Button variant="outline" disabled={disabled} onClick={() => setDraft(null)}>
                取消
              </Button>
              <Button
                type="submit"
                variant="outline"
                outlineTone="accent"
                busy={disabled}
                disabled={!draft.name.trim() || !draft.start || !draft.end || !draft.days.length}
              >
                保存
              </Button>
            </DialogFooter>
          </form>
        </Dialog>
      )}
    </SettingGroup>
  );
}
