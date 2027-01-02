import { Button, QueryError, Select, SettingGroup, SettingRow, Toggle } from '@islune/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from 'react';
import { getSetting, setSetting, type Notify } from './api';
import {
  defaultGestures,
  dockGesture,
  gestureActions,
  gestures,
  resolveGestures,
  type GestureAction,
  type GestureSettings,
} from './gestures';
import { MobileShortcutSettings } from './MobileShortcuts';

const key = 'ui.mobileGestures';
const settings = {
  queryKey: [key],
  queryFn: async () => resolveGestures(await getSetting<Partial<GestureSettings>>(key)),
};

export function GestureSettingsPanel({
  hideHome,
  anchor,
  notify,
}: {
  hideHome: boolean;
  anchor?: string;
  notify: Notify;
}) {
  const client = useQueryClient();
  const { data = defaultGestures, isSuccess, error, refetch } = useQuery(settings);
  const save = useMutation({
    mutationFn: (value: GestureSettings) => setSetting(key, value),
    onSuccess: (_, value) => client.setQueryData(settings.queryKey, value),
    onError: (error) => notify(error.message, 'error'),
  });
  const [keyboard, setKeyboard] = useState(!!anchor?.startsWith('setting-shortcut-'));
  const Chevron = keyboard ? ChevronUp : ChevronDown;
  const disabled = !isSuccess || save.isPending;
  const changed = !data.enabled || gestures.some(([id]) => data[id] !== defaultGestures[id]);
  return (
    <>
      <SettingGroup
        title="底栏手势"
        action={
          <Button
            variant="outline"
            disabled={disabled || !changed}
            onClick={() => save.mutate(defaultGestures)}
            aria-label="恢复默认手势"
          >
            <RotateCcw size={15} aria-hidden="true" />
            重置
          </Button>
        }
      >
        <QueryError error={error} retry={refetch} />
        <SettingRow
          id="setting-gestures"
          title="启用快捷手势"
          description="在底部导航栏滑动，执行对应方向的操作"
        >
          <Toggle
            checked={data.enabled}
            disabled={disabled}
            onChange={(enabled) => save.mutate({ ...data, enabled })}
          />
        </SettingRow>
        {gestures.map(([id, label]) => (
          <SettingRow key={id} id={'setting-gesture-' + id} title={label}>
            <Select
              aria-label={label}
              disabled={disabled || !data.enabled}
              value={hideHome && data[id] === 'home' ? 'apps' : data[id]}
              onChange={(e) => save.mutate({ ...data, [id]: e.target.value })}
            >
              {Object.entries(gestureActions)
                .filter(([action]) => !hideHome || action !== 'home')
                .map(([action, title]) => (
                  <option key={action} value={action}>
                    {title}
                  </option>
                ))}
            </Select>
          </SettingRow>
        ))}
      </SettingGroup>
      <SettingGroup title="更多输入方式">
        <SettingRow id="setting-keyboard" title="外接键盘" description="为外接键盘自定义按键组合">
          <Button
            variant="outline"
            aria-expanded={keyboard}
            aria-controls="mobile-keyboard"
            aria-label="配置外接键盘"
            onClick={() => setKeyboard(!keyboard)}
          >
            {keyboard ? '收起' : '配置'}
            <Chevron aria-hidden="true" size={16} />
          </Button>
        </SettingRow>
      </SettingGroup>
      <div id="mobile-keyboard" hidden={!keyboard}>
        {keyboard && <MobileShortcutSettings />}
      </div>
    </>
  );
}

type Drag = { id: number; x: number; y: number; moved: boolean };

// React Aria releases implicit capture on press. Track the original pointer
// until release, even when an upward swipe ends outside the navigation bar.
export function useDockGestures(
  dock: RefObject<HTMLElement | null>,
  enabled: boolean,
  run: (action: GestureAction) => void,
) {
  const { data } = useQuery(settings);
  const suppressClick = useRef(false);
  const active = enabled && !!data?.enabled;
  const trigger = useEffectEvent((dx: number, dy: number) => {
    const gesture = dockGesture(dx, dy);
    if (active && gesture && data[gesture] !== 'none') run(data[gesture]);
  });

  useEffect(() => {
    if (!active) return;
    let drag: Drag | undefined;
    function cancel() {
      drag = undefined;
    }
    function start(event: PointerEvent) {
      suppressClick.current = false;
      drag =
        event.isPrimary &&
        event.pointerType === 'touch' &&
        event.target instanceof Node &&
        dock.current?.contains(event.target)
          ? { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
          : undefined;
    }
    function track(event: PointerEvent) {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (Math.hypot(dx, dy) > 12) drag.moved = true;
      if (event.type !== 'pointerup') return;
      suppressClick.current = drag.moved;
      cancel();
      trigger(dx, dy);
    }
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    window.addEventListener('pointerdown', start, options);
    window.addEventListener('pointermove', track, options);
    window.addEventListener('pointerup', track, options);
    window.addEventListener('pointercancel', cancel, options);
    window.addEventListener('blur', cancel, options);
    return () => events.abort();
  }, [active, dock]);

  return {
    'data-gestures': active,
    onClickCapture(event: MouseEvent) {
      // Android may synthesize a click over the starting tab even after a drag.
      if (!suppressClick.current || !event.detail) return;
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
