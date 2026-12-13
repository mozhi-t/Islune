export const notificationQueryKey = 'notification.preferences';

export interface DisturbSchedule {
  id: string;
  name: string;
  start: string;
  end: string;
  days: number[];
  enabled: boolean;
}

export interface NotificationPreferences {
  enabled?: boolean;
  doNotDisturb?: boolean;
  channel?: 'application' | 'windows';
  pauseUntil?: number | null;
  automaticDoNotDisturb?: boolean;
  disturbSchedules?: DisturbSchedule[];
}

export interface NotificationSettingsSnapshot {
  preferences: NotificationPreferences | null;
  disturb: 'off' | 'manual' | 'automatic' | 'suppressed';
}

const minute = 60_000;

export function notificationPauseDeadline(minutes: number | 'today', now = Date.now()) {
  if (minutes === 'today') {
    const date = new Date(now);
    return date.setHours(24, 0, 0, 0);
  }
  return now + minutes * minute;
}

export function notificationPauseRemaining(deadline: number, now: number) {
  const seconds = Math.ceil((deadline - now) / 1000);
  if (seconds <= 0) return '';
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}
