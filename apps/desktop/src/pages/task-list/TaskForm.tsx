import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
  Button,
  Checkbox,
  CheckboxGroup,
  RadioGroup,
  Radio,
  Label,
  Description,
  NumberField,
  Disclosure,
  Separator,
  Field,
  Input,
  Select,
  SelectControl,
  ListBox,
  Switch,
  Textarea,
} from '@islune/ui';
import { TaskDatePicker, TaskTimeField } from './TaskDateFields';
import { db, number, text, type Row } from '../../services/core';
import { taskListPlugin } from '../../services/task-list';
import { dayInZone, leads, presets, priorities, shiftDay, type Draft } from './task-model';

export function TaskForm({
  draft: d,
  setDraft: set,
  categories,
  subtasks,
  refresh,
  seriesAction,
  busy,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  categories: Row[];
  subtasks: Row[];
  refresh: () => void;
  seriesAction: (stop: boolean) => void;
  busy: boolean;
}) {
  return (
    <>
      <Field label="任务描述">
        <Textarea
          variant="secondary"
          autoFocus
          required
          maxLength={300}
          rows={3}
          value={d.title}
          onChange={(e) => set({ ...d, title: e.target.value })}
          placeholder="接下来要做什么？"
        />
      </Field>
      <TaskDatePicker
        value={d.date}
        today={dayInZone(d.timezone)}
        onChange={(date) => set({ ...d, date, time: date ? d.time : '' })}
      />
      {d.date && <TaskTimeField value={d.time} onChange={(time) => set({ ...d, time })} />}
      <RadioGroup
        aria-label="任务优先级"
        value={String(d.priority)}
        onChange={(value) => set({ ...d, priority: Number(value) })}
        orientation="horizontal"
        className="task-priority-picker"
      >
        <Label>优先级</Label>
        {[1, 2, 3, 0].map((p) => (
          <Radio key={p} value={String(p)} className={`task-priority-choice task-radio-${p}`}>
            <Radio.Content>
              <Radio.Control>
                <Radio.Indicator />
              </Radio.Control>
              <Label>{priorities[p]}</Label>
            </Radio.Content>
          </Radio>
        ))}
      </RadioGroup>
      <div className="task-toggle-row">
        <label htmlFor="task-notify">是否通知</label>
        <Switch
          id="task-notify"
          aria-label="是否通知"
          checked={d.notify}
          onChange={(e) => set({ ...d, notify: e.target.checked })}
        />
      </div>
      <SelectControl
        selectionMode="multiple"
        variant="secondary"
        className="task-reminders"
        isDisabled={!d.notify}
        value={d.offsets.map(String)}
        onChange={(selected) => set({ ...d, offsets: selected.map(Number) })}
        placeholder="选择提醒时间"
      >
        <Label>通知时间</Label>
        <SelectControl.Trigger>
          <SelectControl.Value />
          <SelectControl.Indicator />
        </SelectControl.Trigger>
        <Description>可多选；未指定时间时，以当天23:59为基准。</Description>
        <SelectControl.Popover>
          <ListBox>
            {leads.map(([n, label]) => (
              <ListBox.Item key={n} id={String(n)} textValue={label}>
                {label}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
          </ListBox>
        </SelectControl.Popover>
      </SelectControl>
      <div className="task-toggle-row">
        <label htmlFor="task-repeat">是否重复</label>
        <Switch
          id="task-repeat"
          aria-label="是否重复"
          checked={d.repeat}
          disabled={!!d.seriesId}
          onChange={(e) => set({ ...d, repeat: e.target.checked })}
        />
      </div>
      {d.seriesId && (
        <p className="task-series-scope">
          本次任务来自重复系列。后续规则仅在点击“将设置应用于后续重复”时生效；停止系列请使用“停止后续重复”。
        </p>
      )}
      {d.repeat && <RepeatFields rule={d.rule} onChange={(rule) => set({ ...d, rule })} />}
      <Separator className="task-form-divider" />
      <Field label="分类">
        <Select
          variant="secondary"
          value={d.category}
          onChange={(e) => set({ ...d, category: e.target.value })}
        >
          <option value="">未分类</option>
          {categories.map((c) => (
            <option value={c.id} key={c.id}>
              {text(c, 'name')}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="标签" hint="用逗号或空格分隔">
        <Input
          variant="secondary"
          id="task-tags"
          value={d.tags}
          onChange={(e) => set({ ...d, tags: e.target.value })}
          placeholder="工作, 个人"
        />
      </Field>
      <Disclosure className="task-details">
        <Disclosure.Heading>
          <Button slot="trigger" variant="ghost">
            备注与更多信息
            <Disclosure.Indicator />
          </Button>
        </Disclosure.Heading>
        <Disclosure.Content>
          <Disclosure.Body>
            <Textarea
              variant="secondary"
              aria-label="任务备注"
              rows={3}
              value={d.description}
              onChange={(e) => set({ ...d, description: e.target.value })}
            />
            {d.legacy && Object.keys(d.legacy).length > 0 && (
              <p>
                原日程：{String(d.legacy.start_at || '')} — {String(d.legacy.end_at || '')}
                <br />
                {String(d.legacy.location || '')}
              </p>
            )}
            {d.id && (
              <>
                <h3>子任务</h3>
                {subtasks
                  .filter((s) => s.task_id === d.id)
                  .map((s) => (
                    <label className="task-subtask" key={s.id}>
                      <Checkbox
                        checked={!!number(s, 'completed')}
                        onChange={(e) =>
                          void db
                            .update(taskListPlugin, 'subtasks', s.id, {
                              completed: +e.target.checked,
                            })
                            .then(refresh)
                        }
                      />
                      {text(s, 'title')}
                      <Button
                        variant="ghost"
                        aria-label="删除子任务"
                        onClick={() =>
                          void db.remove(taskListPlugin, 'subtasks', s.id).then(refresh)
                        }
                      >
                        <Trash2 size={13} />
                      </Button>
                    </label>
                  ))}
                <Input
                  variant="secondary"
                  aria-label="添加子任务"
                  placeholder="输入子任务，按Enter添加"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && e.currentTarget.value.trim()) {
                      e.preventDefault();
                      const input = e.currentTarget;
                      void db
                        .insert(taskListPlugin, 'subtasks', {
                          task_id: d.id,
                          title: input.value.trim(),
                        })
                        .then(() => {
                          input.value = '';
                          refresh();
                        });
                    }
                  }}
                />
              </>
            )}
          </Disclosure.Body>
        </Disclosure.Content>
      </Disclosure>
      {d.seriesId && (
        <div className="task-series-actions">
          <p>保存仅修改本次任务。</p>
          <Button disabled={busy || !d.repeat} onClick={() => seriesAction(false)}>
            将设置应用于后续重复
          </Button>
          <Button disabled={busy} onClick={() => seriesAction(true)}>
            停止后续重复
          </Button>
        </div>
      )}
    </>
  );
}
function RepeatFields({ rule, onChange }: { rule: string; onChange: (rule: string) => void }) {
  const [custom, setCustom] = useState(!presets.some(([r]) => r === rule));
  const parts: Record<string, string> = Object.fromEntries(
    rule.split(';').map((p) => p.split('=')),
  );
  function set(patch: Record<string, string | undefined>) {
    onChange(
      Object.entries({ ...parts, ...patch })
        .filter(([, v]) => v)
        .map(([k, v]) => `${k}=${v}`)
        .join(';'),
    );
  }
  return (
    <div className="task-repeat-fields">
      <Field label="重复规则">
        <Select
          variant="secondary"
          value={custom ? 'custom' : rule}
          onChange={(e) => {
            setCustom(e.target.value === 'custom');
            if (e.target.value !== 'custom') onChange(e.target.value);
          }}
        >
          {presets.map(([r, label]) => (
            <option key={r} value={r}>
              {label}
            </option>
          ))}
          <option value="custom">自定义</option>
        </Select>
      </Field>
      {custom && (
        <>
          <div className="task-custom-interval">
            <NumberField
              variant="secondary"
              aria-label="重复间隔"
              minValue={1}
              maxValue={365}
              value={Number(parts.INTERVAL || '1')}
              onChange={(value) =>
                set({ INTERVAL: Number.isFinite(value) ? String(value) : undefined })
              }
            >
              <Label>每隔</Label>
              <NumberField.Group>
                <NumberField.DecrementButton />
                <NumberField.Input />
                <NumberField.IncrementButton />
              </NumberField.Group>
            </NumberField>
            <Field label="周期">
              <Select
                variant="secondary"
                value={parts.FREQ || 'DAILY'}
                onChange={(e) => set({ FREQ: e.target.value, BYDAY: undefined })}
              >
                <option value="DAILY">天</option>
                <option value="WEEKLY">周</option>
                <option value="MONTHLY">月</option>
                <option value="YEARLY">年</option>
              </Select>
            </Field>
          </div>
          {parts.FREQ === 'WEEKLY' && (
            <CheckboxGroup
              aria-label="重复星期"
              className="task-weekdays"
              value={(parts.BYDAY || '').split(',').filter(Boolean)}
              onChange={(days) => set({ BYDAY: days.join(',') })}
            >
              <Label>星期</Label>
              <div className="task-checkbox-options">
                {['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'].map((day, i) => (
                  <label key={day}>
                    <Checkbox value={day} />
                    {'一二三四五六日'[i]}
                  </label>
                ))}
              </div>
            </CheckboxGroup>
          )}
          <Field label="结束条件">
            <Select
              variant="secondary"
              value={parts.COUNT ? 'count' : parts.UNTIL ? 'date' : 'never'}
              onChange={(e) =>
                set({
                  COUNT: e.target.value === 'count' ? '10' : undefined,
                  UNTIL:
                    e.target.value === 'date'
                      ? `${shiftDay(new Date().toISOString().slice(0, 10), 30).replaceAll('-', '')}T235959Z`
                      : undefined,
                })
              }
            >
              <option value="never">永不结束</option>
              <option value="count">指定次数</option>
              <option value="date">指定日期</option>
            </Select>
          </Field>
          {parts.COUNT && (
            <NumberField
              variant="secondary"
              aria-label="重复次数"
              minValue={1}
              maxValue={10000}
              value={Number(parts.COUNT)}
              onChange={(value) =>
                set({ COUNT: Number.isFinite(value) ? String(value) : undefined })
              }
            >
              <Label>重复次数</Label>
              <NumberField.Group>
                <NumberField.DecrementButton />
                <NumberField.Input />
                <NumberField.IncrementButton />
              </NumberField.Group>
            </NumberField>
          )}
          {parts.UNTIL && (
            <TaskDatePicker
              label="重复结束日期"
              clearLabel="清空结束日期"
              selectTodayOnOpen={false}
              today={dayInZone('Asia/Shanghai')}
              value={`${parts.UNTIL.slice(0, 4)}-${parts.UNTIL.slice(4, 6)}-${parts.UNTIL.slice(6, 8)}`}
              onChange={(date) =>
                set({ UNTIL: date ? `${date.replaceAll('-', '')}T235959Z` : undefined })
              }
            />
          )}
        </>
      )}
    </div>
  );
}
