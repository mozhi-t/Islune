import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Button,
  Dialog,
  DialogFooter,
  Field,
  Input,
  ListBox,
  Select,
  SelectControl,
  SettingGroup,
  SettingRow,
  Toggle,
} from '@islune/ui';
import {
  notificationPauseDeadline,
  notificationPauseRemaining,
  type NotificationPreferences,
  type NotificationSettingsSnapshot,
} from '../../services/notification-preferences';
import { AutomaticDisturbSettings } from './AutomaticDisturbSettings';

const pausePresets = [1, 3, 6, 12];

export function NotificationSettings({
  channel,
  value,
  disturb,
  pending,
  saving,
  onChange,
}: {
  channel?: ReactNode;
  value?: NotificationPreferences | null;
  disturb: NotificationSettingsSnapshot['disturb'];
  pending: boolean;
  saving: boolean;
  onChange: (patch: NotificationPreferences) => Promise<boolean>;
}) {
  const [now, setNow] = useState(Date.now);
  const [custom, setCustom] = useState(false);
  const durationTrigger = useRef<HTMLButtonElement>(null);
  const endButton = useRef<HTMLButtonElement>(null);
  const restorePauseFocus = useRef(false);
  const until = typeof value?.pauseUntil === 'number' ? value.pauseUntil : 0;
  const remaining = notificationPauseRemaining(until, now);
  const paused = Boolean(remaining);
  const disturbed = disturb === 'manual' || disturb === 'automatic';

  useLayoutEffect(() => {
    if (!restorePauseFocus.current || custom || saving) return;
    restorePauseFocus.current = false;
    (paused ? endButton.current : durationTrigger.current)?.focus({ preventScroll: true });
  }, [paused, custom, saving]);

  useEffect(() => {
    if (disturbed) setCustom(false);
  }, [disturbed]);

  useEffect(() => {
    setNow(Date.now());
    if (until <= Date.now()) return;
    const update = () => {
      const current = Date.now();
      setNow(current);
      if (until <= current) window.clearInterval(timer);
    };
    const timer = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [until]);

  async function pause(duration: number | 'today') {
    if (pending || saving || disturbed) return;
    const current = Date.now();
    const deadline = notificationPauseDeadline(duration, current);
    if (!Number.isSafeInteger(deadline) || deadline <= current) return;
    restorePauseFocus.current = true;
    setNow(current);
    if (await onChange({ pauseUntil: deadline })) setCustom(false);
    else restorePauseFocus.current = false;
  }

  return (
    <>
      <SettingGroup title="接收与显示">
        <SettingRow
          id="setting-system-notifications"
          title="通知提醒"
          description="收到新通知时显示提醒，关闭后仍可在通知中心查看长期通知"
        >
          <Toggle
            checked={value?.enabled !== false}
            disabled={pending || saving}
            onChange={(enabled) => onChange({ enabled })}
          />
        </SettingRow>
        {channel ?? (
          <SettingRow
            id="setting-notification-channel"
            title="通知渠道"
            description="窗口在后台或托盘时，选择桌面右下角提醒的显示方式"
          >
            <Select
              className="notification-setting-select"
              aria-label="通知渠道"
              disabled={pending || saving}
              value={value?.channel === 'application' ? 'application' : 'windows'}
              onChange={(event) =>
                void onChange({
                  channel: event.target.value === 'application' ? 'application' : 'windows',
                })
              }
            >
              <option value="application">应用样式</option>
              <option value="windows">Windows 通知</option>
            </Select>
          </SettingRow>
        )}
      </SettingGroup>
      <SettingGroup title="暂停与勿扰">
        <SettingRow
          id="setting-do-not-disturb"
          title="勿扰模式"
          description={
            disturb === 'automatic'
              ? '当前由时段开启。关闭后，本次时段内保持关闭。'
              : disturb === 'suppressed'
                ? '本次自动勿扰时段已跳过'
                : '手动开启后持续静音，通知仍会进入通知中心'
          }
        >
          <Toggle
            checked={disturbed}
            disabled={pending || saving}
            onChange={(doNotDisturb) => onChange({ doNotDisturb })}
          />
        </SettingRow>
        <SettingRow
          id="setting-notification-pause"
          title="临时静音"
          description={
            disturbed
              ? paused
                ? '勿扰期间继续计时，无法调整'
                : '勿扰期间无法设置临时静音。'
              : channel
                ? '暂停弹出提醒，通知仍会进入通知中心。'
                : '暂停弹出桌面提醒，通知仍会进入通知中心。'
          }
        >
          {paused ? (
            <div className="notification-pause-actions">
              <div
                className="notification-setting-select notification-pause-display"
                role="timer"
                aria-live="off"
              >
                <span>剩余</span>
                {remaining}
              </div>
              <Button
                ref={endButton}
                variant="outline"
                outlineTone="danger"
                disabled={disturbed || saving}
                onClick={async () => {
                  restorePauseFocus.current = true;
                  if (!(await onChange({ pauseUntil: null }))) restorePauseFocus.current = false;
                }}
              >
                结束
              </Button>
            </div>
          ) : (
            <SelectControl
              aria-label="暂停时长"
              className="islune-select notification-setting-select"
              variant="secondary"
              isDisabled={pending || saving || disturbed}
              placeholder="选择时长"
              value={null}
              onChange={(choice) => {
                if (choice === 'custom') {
                  setCustom(true);
                } else if (choice === 'today') {
                  void pause('today');
                } else if (typeof choice === 'string' && pausePresets.includes(Number(choice))) {
                  void pause(Number(choice) * 60);
                }
              }}
            >
              <SelectControl.Trigger ref={durationTrigger}>
                <SelectControl.Value />
                <SelectControl.Indicator />
              </SelectControl.Trigger>
              <SelectControl.Popover>
                <ListBox>
                  {pausePresets.map((hours) => (
                    <ListBox.Item id={String(hours)} key={hours} textValue={`${hours} 小时`}>
                      {hours} 小时
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                  <ListBox.Item id="today" textValue="今天">
                    今天
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                  <ListBox.Item id="custom" textValue="自定义时长">
                    自定义时长
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                </ListBox>
              </SelectControl.Popover>
            </SelectControl>
          )}
        </SettingRow>
      </SettingGroup>
      <AutomaticDisturbSettings
        enabled={value?.automaticDoNotDisturb === true}
        schedules={Array.isArray(value?.disturbSchedules) ? value.disturbSchedules : []}
        disabled={pending || saving}
        onChange={onChange}
      />
      {custom && (
        <Dialog
          closeButtonVariant="outline"
          open
          size="compact"
          title="自定义暂停时长"
          onOpenChange={setCustom}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const duration = Number(new FormData(event.currentTarget).get('minutes'));
              if (Number.isSafeInteger(duration) && duration > 0) void pause(duration);
            }}
          >
            <Field label="暂停时长（分钟）">
              <Input autoFocus name="minutes" type="number" min={1} step={1} required />
            </Field>
            <DialogFooter>
              <Button variant="outline" onClick={() => setCustom(false)}>
                取消
              </Button>
              <Button type="submit" variant="outline" outlineTone="accent" busy={saving}>
                暂停
              </Button>
            </DialogFooter>
          </form>
        </Dialog>
      )}
    </>
  );
}
