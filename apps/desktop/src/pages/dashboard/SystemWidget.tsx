import {
  createContext,
  useContext,
  useEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient, useMutation, useIsMutating } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import {
  Bell,
  Monitor,
  Moon,
  Sun,
  CloudCheck,
  CloudOff,
  Database,
  HardDrive,
  RefreshCw,
  Shield,
  Quote,
  CalendarDays,
  ChartNoAxesColumn,
} from 'lucide-react';
import { themeMode } from '@islune/ui/appearance';
import { useDesktopPreferences, useSetDesktopPreferences } from '../../shell/appearance';
import { Button, ProgressCircle } from '@islune/ui';
import { notificationsQuery } from '../../components/NotificationCenter';
import { call } from '../../services/core';
import { flushAll } from '../../services/autosave';
import { useAppStore } from '../../stores/app';
import { useSyncStatus } from '../settings/SyncSettings';
import {
  categoryLabels,
  storageAnalysisKey,
  formatStorageSize,
  type StorageReport,
} from '../settings/StorageAnalysis';
import { Photo, TextWidget } from './PersonalWidgets';
import type { Widget } from './layout';
import { dailyVerses, localVerses, verseDay } from './daily-verses';

const desktop = isTauri();
export const DashboardActive = createContext(true);
const notify = (msg: string, kind = 'info') => useAppStore.getState().notify(msg, kind);
const failure = (error: Error) => notify(error.message, 'error');
function useNow(period = 60000) {
  const active = useContext(DashboardActive);
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    let timer: number;
    function tick() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const now = new Date();
      setDate((previous) =>
        Math.floor(+previous / period) === Math.floor(+now / period) ? previous : now,
      );
      const delay = period - (+now % period);
      timer = window.setTimeout(tick, Math.ceil(delay) + 2);
    }
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [active, period]);
  return date;
}
const pad = (n: number) => String(n).padStart(2, '0');
function Clock({ dial }: { dial: boolean }) {
  const now = useNow(1000),
    hour = now.getHours(),
    minute = now.getMinutes(),
    second = now.getSeconds();
  if (!dial)
    return (
      <div className="digital">
        <span className="date-label">
          {hour >= 6 && hour < 18 ? <Sun /> : <Moon />}
          {now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}
        </span>
        <time>
          {pad(hour)}
          <span>:</span>
          {pad(minute)}
          <small>{pad(second)}</small>
        </time>
      </div>
    );
  return (
    <svg
      className="clock-face"
      viewBox="-52 -52 104 104"
      role="img"
      aria-label={now.toLocaleTimeString('zh-CN')}
    >
      <circle r="50" className="dial-paper" />
      {Array.from({ length: 60 }, (_, i) => (
        <path
          key={i}
          className="tick-mark"
          style={{ animationDelay: i * 16 + 'ms' }}
          transform={'rotate(' + i * 6 + ')'}
          d={i % 5 ? 'M0 -48v2' : 'M0 -48v5'}
          stroke="currentColor"
          strokeWidth={i % 5 ? 0.6 : 1.6}
          opacity={i % 5 ? 0.32 : 0.9}
          strokeLinecap="round"
        />
      ))}
      {[12, 3, 6, 9].map((n, i) => (
        <text
          key={n}
          x={[0, 34, 0, -34][i]}
          y={[-31, 3, 37, 3][i]}
          fontSize="9"
          fontWeight="600"
          textAnchor="middle"
          fill="currentColor"
        >
          {n}
        </text>
      ))}
      <g stroke="currentColor" strokeLinecap="round">
        <path
          d="M0 3V-21"
          strokeWidth="3.5"
          transform={'rotate(' + (hour * 30 + minute / 2) + ')'}
        />
        <path
          d="M0 4V-31"
          strokeWidth="2"
          transform={'rotate(' + (minute * 6 + second / 10) + ')'}
        />
        <path d="M0 7V-41" stroke="var(--accent)" transform={'rotate(' + second * 6 + ')'} />
      </g>
      <circle r="2.5" fill="var(--accent)" />
    </svg>
  );
}
function Month() {
  const now = useNow(),
    month = now.getMonth(),
    year = now.getFullYear();
  const offset = (new Date(year, month, 1).getDay() + 6) % 7;
  const length = new Date(year, month + 1, 0).getDate();
  return (
    <div className="tile-stack month">
      <strong>
        <CalendarDays />
        {month + 1} 月<small>{year}</small>
      </strong>
      <span className="month-grid">
        {'一二三四五六日'.split('').map((day) => (
          <small key={day}>{day}</small>
        ))}
        {Array.from({ length }, (_, i) => (
          <span
            key={i}
            style={{
              gridColumnStart: i === 0 ? offset + 1 : undefined,
              animationDelay: ((i + offset) % 7) * 36 + 'ms',
            }}
            data-week={
              Math.floor((i + offset) / 7) === Math.floor((now.getDate() - 1 + offset) / 7)
            }
            data-weekend={(i + offset) % 7 > 4}
            aria-current={now.getDate() === i + 1 ? 'date' : undefined}
          >
            {i + 1}
          </span>
        ))}
      </span>
    </div>
  );
}
function MiniClock({ arc }: { arc: boolean }) {
  const date = useNow();
  const h = date.getHours();
  const m = date.getMinutes();
  const angle = ((h * 60 + m) / 1440) * Math.PI;
  if (!arc)
    return (
      <div className="plain-clock">
        <b>{pad(h)}</b>
        <b>{pad(m)}</b>
        <small>{date.toLocaleDateString('zh-CN', { weekday: 'short' })}</small>
      </div>
    );
  return (
    <div className="day-clock">
      <time>
        {pad(h)}:{pad(m)}
      </time>
      <svg viewBox="0 0 180 66" aria-hidden>
        <path
          d="M8 57 Q90 -43 172 57"
          fill="none"
          stroke="currentColor"
          strokeDasharray="2 4"
          strokeWidth="1.6"
        />
        <circle
          cx={8 + (164 * angle) / Math.PI}
          cy={57 - 200 * (angle / Math.PI) * (1 - angle / Math.PI)}
          r="6"
          fill="currentColor"
        />
        <path d="M6 58 H174" stroke="currentColor" opacity=".32" />
      </svg>
      <span>
        <small>00:00</small>
        <small>12:00</small>
        <small>24:00</small>
      </span>
    </div>
  );
}
function DateTile({ week }: { week: boolean }) {
  const date = useNow();
  const offset = (date.getDay() + 6) % 7;
  if (!week)
    return (
      <div className="tile-stack date-tile">
        <strong>{date.getMonth() + 1} 月</strong>
        <b>{date.getDate()}</b>
        <small>{date.toLocaleDateString('zh-CN', { weekday: 'long' })}</small>
      </div>
    );
  return (
    <div className="tile-stack week-tile">
      <strong>
        <CalendarDays />
        {date.getMonth() + 1} 月<small>{date.getFullYear()}</small>
      </strong>
      <span>
        {Array.from('一二三四五六日', (label, i) => {
          const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset + i);
          return (
            <span
              key={label}
              aria-current={i === offset ? 'date' : undefined}
              style={{ animationDelay: i * 24 + 'ms' }}
            >
              <small>{label}</small>
              <b>{d.getDate()}</b>
            </span>
          );
        })}
      </span>
    </div>
  );
}
function Periods() {
  const now = useNow();
  const year = now.getFullYear(),
    month = now.getMonth(),
    day = now.getDate();
  const periods: [string, Date, Date][] = [
    ['今日', new Date(year, month, day), new Date(year, month, day + 1)],
    ['本月', new Date(year, month, 1), new Date(year, month + 1, 1)],
    ['今年', new Date(year, 0, 1), new Date(year + 1, 0, 1)],
  ];
  return (
    <div className="tile-stack periods">
      <strong>
        <ChartNoAxesColumn />
        时间余额
      </strong>
      {periods.map(([label, start, end], i) => {
        const left = +end - +now;
        return (
          <span key={label}>
            <span>
              {label}
              <b>
                {i
                  ? Math.ceil(left / 86400000) + ' 天'
                  : Math.floor(left / 3600000) + ' 小时 ' + (Math.floor(left / 60000) % 60) + ' 分'}
              </b>
            </span>
            <span className="bar elapsed-track">
              <i style={{ width: (100 * left) / (+end - +start) + '%' }} />
            </span>
          </span>
        );
      })}
    </div>
  );
}
function RollingDigit({ value }: { value: string }) {
  const [pair, setPair] = useState({ current: value, previous: '' });
  if (pair.current !== value) setPair({ current: value, previous: pair.current });
  return (
    <i className="rolling-digit" key={value} data-previous={pair.previous || undefined}>
      {value}
    </i>
  );
}
function Year({
  daily,
  item,
  update,
}: {
  daily: boolean;
  item?: Widget;
  update?: (settings: Widget['settings']) => void;
}) {
  const precision = Number(item?.settings.precision ?? (daily ? 4 : 0));
  const places = Number.isInteger(precision) && precision >= 0 && precision <= 6 ? precision : 0;
  const date = useNow(1000);
  const year = date.getFullYear(),
    month = date.getMonth(),
    day = date.getDate();
  const start = daily ? +new Date(year, month, day) : +new Date(year, 0, 1);
  const end = daily ? +new Date(year, month, day + 1) : +new Date(year + 1, 0, 1);
  const fraction = (Math.floor(+date / 1000) * 1000 - start) / (end - start);
  const label = daily ? '今日已过' : '今年已过';
  const value = Math.floor(fraction * 100_000_000)
    .toString()
    .padStart(7, '0');
  const digits = value.slice(-6);
  const integer = value.slice(0, -6);
  const digitWidth = 0.62 * (integer.length + places) + (places ? 0.3 : 0) + 0.68;
  return (
    <Action
      label={
        label +
        ' ' +
        integer +
        (places ? '.' + digits.slice(0, places) : '') +
        '%，点击切换小数位数'
      }
      onClick={() => update?.({ ...item?.settings, precision: (places + 1) % 7 })}
    >
      <span className="tile-stack elapsed-year">
        <strong>
          <ChartNoAxesColumn />
          {daily ? (
            <>
              {month + 1} 月 {day} 日
            </>
          ) : (
            <>
              {year} 年<small>剩余 {Math.ceil((end - +date) / 86400000)} 天</small>
            </>
          )}
        </strong>
        <span className="elapsed-value">
          <span>{label}</span>
          <span className="elapsed-number" aria-hidden>
            <b style={{ '--digit-width': digitWidth } as CSSProperties}>
              {[...integer].map((digit, i) => (
                <span className="integer-slot" key={integer.length - i}>
                  <RollingDigit value={digit} />
                </span>
              ))}
              {['.', ...digits].map((digit, i) => (
                <span key={i} data-show={places > 0 && i <= places}>
                  {i === 0 || i > places ? digit : <RollingDigit value={digit} />}
                </span>
              ))}
              <small>%</small>
            </b>
          </span>
        </span>
        <span className="bar elapsed-track">
          <i style={{ width: 100 * fraction + '%' }} />
        </span>
      </span>
    </Action>
  );
}

function YearHeatmap() {
  const date = useNow(),
    year = date.getFullYear();
  const days = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000;
  const day = (Date.UTC(year, date.getMonth(), date.getDate()) - Date.UTC(year, 0, 1)) / 86400000;
  return (
    <div className="tile-stack year">
      <strong>
        <ChartNoAxesColumn />
        {year} 年<small>剩余 {days - day} 天</small>
      </strong>
      <b>
        {Math.floor((day / days) * 100)}
        <small>%</small>
      </b>
      <span className="year-grid">
        {Array.from({ length: 52 }, (_, i) => (
          <i
            key={i}
            style={{ animationDelay: (i % 13) * 25 + Math.floor(i / 13) * 28 + 'ms' }}
            data-quarter={Math.floor(i / 13)}
            data-filled={i < Math.floor((day / days) * 52)}
          />
        ))}
      </span>
    </div>
  );
}
function Verse({ preview }: { preview: boolean }) {
  const active = useContext(DashboardActive);
  const date = useNow();
  const [index] = useState(() => (preview ? 0 : Math.floor(Math.random() * 3)));
  const day = verseDay(date);
  const { data } = useQuery({
    queryKey: ['dashboard-verses', day],
    queryFn: () => dailyVerses(day),
    enabled: desktop && active && !preview,
    networkMode: 'always',
    retry: false,
    staleTime: Infinity,
  });
  const lines = preview ? localVerses(date) : (data ?? localVerses(date));
  const [verse, author] = lines[index];
  return (
    <div className="tile-stack verse">
      <Quote />
      <span key={verse} title={verse + ' —— ' + author}>
        {verse}
        <small>—— {author}</small>
      </span>
      <i className="verse-sun" aria-hidden />
      <svg className="hills" viewBox="0 0 480 100" preserveAspectRatio="none" aria-hidden>
        <path d="M0 64Q80 14 158 56T310 47T480 44V100H0Z" fill="currentColor" opacity=".09" />
        <path d="M0 75Q60 35 165 81T330 68T480 52V100H0Z" fill="currentColor" opacity=".13" />
        <path d="M0 90Q66 62 156 87T375 81T480 65V100H0Z" fill="currentColor" opacity=".17" />
      </svg>
    </div>
  );
}
function Action({
  children,
  onClick,
  label,
  disabled = false,
}: {
  children: ReactNode;
  onClick: () => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <Button
      className="tile-action"
      aria-label={label}
      title={label}
      variant="ghost"
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </Button>
  );
}
function storageReading(bytes: number) {
  if (bytes < 1_000_000_000) return formatStorageSize(bytes);
  const units = ['GB', 'TB', 'PB', 'EB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log10(bytes) / 3) - 3);
  return (bytes / 1000 ** (index + 3)).toFixed(2) + ' ' + units[index];
}
function Storage({
  database,
  preview,
  chart,
}: {
  database: boolean;
  preview: boolean;
  chart: boolean;
}) {
  const navigate = useNavigate();
  const report = useQuery({
    queryKey: storageAnalysisKey,
    queryFn: () => call<StorageReport>('data_storage_analysis'),
    enabled: desktop && !preview,
    staleTime: 60000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const data = report.data,
    db = data?.database && 'Ok' in data.database ? data.database.Ok : null;
  const title = chart ? '空间构成' : database ? '数据库存储' : '总使用空间';
  const bytes = database ? (db ? db.pageSize * db.pageCount : undefined) : data?.totalBytes;
  const total = preview ? (database ? 24180000 : 186000000) : bytes;
  const shareLabel = database ? '数据库已用页占比' : '数据库占总空间';
  const shareBytes =
    database && db
      ? db.pageCount * db.pageSize - db.freeBytes
      : data?.categories.find((c) => c.id === 'database')?.bytes;
  const share = preview
    ? database
      ? 82
      : 13
    : total && shareBytes !== undefined
      ? Math.min(100, Math.max(0, Math.round((100 * shareBytes) / total)))
      : 0;
  const parts = preview
    ? [55, 24, 13, 8]
    : database && db
      ? [db.tableBytes, db.indexBytes, db.freeBytes, db.internalBytes]
      : (data?.categories.map((c) => c.bytes) ?? []);
  const categories = preview
    ? [
        { label: '附件文件', bytes: 102300000 },
        { label: '备份与快照', bytes: 44640000 },
        { label: '当前数据库', bytes: 24180000 },
      ]
    : chart
      ? (data?.categories ?? [])
          .filter((row) => row.bytes > 0)
          .sort((a, b) => b.bytes - a.bytes)
          .slice(0, 3)
          .map((row) => ({ label: categoryLabels[row.id], bytes: row.bytes }))
      : [];
  return (
    <Action
      label={
        chart || total === undefined
          ? '查看存储分析'
          : '查看存储分析，' +
            title +
            ' ' +
            storageReading(total) +
            '，' +
            shareLabel +
            ' ' +
            share +
            '%'
      }
      onClick={() =>
        navigate('/settings?section=data', {
          state: {
            settingsTarget: database ? 'setting-database-usage' : 'setting-storage-analysis',
          },
        })
      }
    >
      <span className="tile-stack" aria-busy={report.isLoading}>
        <strong>
          {database ? <Database /> : <HardDrive />}
          {title}
        </strong>
        {total === undefined ? (
          <span>{report.isLoading ? '正在分析…' : desktop ? '读取失败' : '仅桌面端可用'}</span>
        ) : (
          <>
            {chart ? (
              <span className="space-chart">
                {categories.length ? (
                  categories.map(({ label, bytes }) => (
                    <span key={label}>
                      <span>
                        {label}
                        <b>{formatStorageSize(bytes)}</b>
                      </span>
                      <span className="bar elapsed-track">
                        <i style={{ width: (total ? (100 * bytes) / total : 0) + '%' }} />
                      </span>
                    </span>
                  ))
                ) : (
                  <small>暂无占用</small>
                )}
              </span>
            ) : (
              <>
                <span className="storage-reading">
                  <b className="size-number" title={formatStorageSize(total)}>
                    {storageReading(total)}
                  </b>
                  <span className="storage-ring" title={shareLabel + ' ' + share + '%'}>
                    <ProgressCircle aria-label={shareLabel} value={share} color="accent">
                      <ProgressCircle.Track>
                        <ProgressCircle.TrackCircle />
                        <ProgressCircle.FillCircle />
                      </ProgressCircle.Track>
                    </ProgressCircle>
                    <span aria-hidden>{share}%</span>
                  </span>
                </span>
                <span className="bar storage-track">
                  {parts.map(
                    (value, i) =>
                      value > 0 && (
                        <i key={i} style={{ flex: value, opacity: 1 / (1 + i * 0.58) }} />
                      ),
                  )}
                </span>
              </>
            )}
          </>
        )}
      </span>
    </Action>
  );
}
function Sync({ preview, compact }: { preview: boolean; compact: boolean }) {
  const client = useQueryClient(),
    navigate = useNavigate();
  const active = useContext(DashboardActive);
  const { data, isLoading, error } = useSyncStatus(desktop && active && !preview);
  const ready =
    data?.configured &&
    data.config?.storageSourceEnabled &&
    data.config.storageSourceVerification?.state === 'healthy';
  const mutationKey = ['home-sync'];
  const busy = useIsMutating({ mutationKey }) > 0;
  const sync = useMutation({
    mutationKey,
    networkMode: 'always',
    mutationFn: async () => {
      await flushAll();
      return call<{ issues?: { count: number } }>('sync_now');
    },
    onSuccess: (report) =>
      notify(
        report?.issues ? '同步部分完成，' + report.issues.count + ' 项未完成' : '同步完成',
        report?.issues ? 'info' : 'success',
      ),
    onError: failure,
    onSettled: () => client.invalidateQueries({ queryKey: ['sync.status'] }),
  });
  const last = preview
    ? '今天 09:32'
    : data?.lastSyncAt
      ? new Date(data.lastSyncAt).toLocaleString('zh-CN', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '尚未同步';
  const failed = !preview && (error || data?.error || sync.isError);
  const state = preview
    ? '同步成功'
    : busy
      ? '正在同步…'
      : isLoading
        ? '正在读取…'
        : failed
          ? '同步失败'
          : !ready
            ? '未配置同步'
            : data.lastSyncIssues
              ? '部分完成'
              : data.lastSyncAt
                ? '同步成功'
                : '等待同步';
  return (
    <Action
      label={ready ? '立即同步' : '打开同步设置'}
      disabled={busy || isLoading}
      onClick={() => (ready ? sync.mutate() : navigate('/settings?section=sync'))}
    >
      <span className="tile-stack sync-widget" data-compact={compact} aria-busy={isLoading}>
        <strong>
          <RefreshCw className={busy ? 'spin' : ''} />
          {compact ? null : '数据同步'}
        </strong>
        <span className="status-value" data-error={!!failed}>
          {!compact && ((!preview && !ready) || failed ? <CloudOff /> : <CloudCheck />)}
          {state}
        </span>
        <small>{!preview && !ready && !data?.lastSyncAt ? '前往同步设置' : last}</small>
      </span>
    </Action>
  );
}
function Protection({ preview }: { preview: boolean }) {
  const client = useQueryClient();
  const key = ['native-privacy-status'];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => call<{ captureSupported: boolean; captureProtected: boolean }>('privacy_status'),
    enabled: desktop && !preview,
  });
  const mutationKey = ['home-protection'];
  const busy = useIsMutating({ mutationKey }) > 0;
  const active = preview || data?.captureProtected,
    supported = preview || data?.captureSupported;
  const mutation = useMutation({
    mutationKey,
    mutationFn: () => call<boolean>('privacy_set_capture_protection', { enabled: !active }),
    onError: failure,
    onSuccess: (simulated) => {
      if (simulated) notify('预览模式下未更改防截屏设置');
      else return client.invalidateQueries({ queryKey: key });
    },
  });
  return (
    <Action
      label={active ? '关闭防截屏' : '开启防截屏'}
      onClick={() => {
        if (!busy) mutation.mutate();
      }}
      disabled={!supported}
    >
      <span className="tile-stack protection" data-protected={!!active} aria-busy={busy}>
        <strong>防截屏</strong>
        <Shield aria-hidden>
          <path className="shield-tick" pathLength="1" d="m9 12 2 2 4-4" />
          <path className="shield-slash shield-gap" pathLength="1" d="M2 2 22 22" />
          <path className="shield-slash" pathLength="1" d="M2 2 22 22" />
        </Shield>
        <small>{!supported ? '当前不可用' : active ? '已开启' : '点击开启'}</small>
      </span>
    </Action>
  );
}
function Notices({ preview, open, list }: { preview: boolean; open: () => void; list: boolean }) {
  const { data, error } = useQuery({ ...notificationsQuery, enabled: desktop && !preview });
  const unread = data?.filter((n) => !n.read);
  if (list) {
    const rows = preview
      ? [
          { id: '1', title: '专注时间结束', read: false },
          { id: '2', title: '读书计划提醒', read: false },
          { id: '3', title: '云端备份已完成', read: true },
        ]
      : data?.slice(0, 4);
    return (
      <Action label="打开最近通知" onClick={open}>
        <span className="tile-stack inbox-widget notice-list">
          <strong>
            <Bell />
            最近通知
          </strong>
          <span>
            {rows?.length ? (
              rows.map((n) => (
                <span key={n.id} data-read={n.read}>
                  <i />
                  {n.title}
                </span>
              ))
            ) : (
              <small>{error ? '读取失败' : '暂无通知'}</small>
            )}
          </span>
        </span>
      </Action>
    );
  }
  return (
    <Action label="打开通知中心" onClick={open}>
      <span className="tile-stack inbox-widget">
        <strong>
          <Bell />
          通知中心
        </strong>
        <b>
          {preview ? 3 : (unread?.length ?? '—')}
          <small> 未读</small>
        </b>
        <small>
          {preview ? '备份已完成' : error ? '读取失败' : (unread?.[0]?.title ?? '暂无新通知')}
        </small>
      </span>
    </Action>
  );
}
const modes = [
  { id: 'light', label: '浅色', Icon: Sun },
  { id: 'dark', label: '深色', Icon: Moon },
  { id: 'system', label: '跟随系统', Icon: Monitor },
] as const;
// Keep the same twelve cubic segments in clockwise order so CSS can interpolate
// the outline. The three lower sun rays join to form the monitor stand.
const themeShapes = {
  light: {
    outline: `M24 14
      C25.8 14 27.5 14.5 29 15.3 C30.5 16.2 31.8 17.5 32.7 19
      C33.5 20.5 34 22.2 34 24 C34 25.8 33.5 27.5 32.7 29
      C31.8 30.5 30.5 31.8 29 32.7 C27.5 33.5 25.8 34 24 34
      C22.2 34 20.5 33.5 19 32.7 C17.5 31.8 16.2 30.5 15.3 29
      C14.5 27.5 14 25.8 14 24 C14 22.2 14.5 20.5 15.3 19
      C16.2 17.5 17.5 16.2 19 15.3 C20.5 14.5 22.2 14 24 14 Z`,
    rays: 'M3 24L8 24 M9 9L12.7 12.7 M24 3L24 8 M39 9L35.3 12.7 M45 24L40 24',
    base: 'M9 39L12.7 35.3 M24 40L24 45 M35.3 35.3L39 39',
  },
  dark: {
    outline: `M20 5
      C18.4 8.2 17.9 11.8 18.5 15.4 C19.1 18.9 20.8 22.1 23.3 24.7
      C25.9 27.2 29.1 28.9 32.6 29.5 C36.2 30.1 39.8 29.6 43 28
      C42.3 31.4 40.6 34.6 38.3 37.2 C35.9 39.7 32.9 41.6 29.5 42.6
      C26.2 43.6 22.6 43.7 19.2 42.8 C15.8 42 12.7 40.2 10.3 37.7
      C7.8 35.3 6 32.2 5.2 28.8 C4.3 25.4 4.4 21.8 5.4 18.5
      C6.4 15.1 8.3 12.1 10.8 9.7 C13.4 7.4 16.6 5.7 20 5 Z`,
    rays: 'M5 24L5 24 M11 10L11 10 M20 5L20 5 M23 25L23 25 M43 28L43 28',
    base: 'M10 38L10 38 M24 43L24 43 M38 37L38 37',
  },
  system: {
    outline: `M24 6
      C30 6 35 6 40 6 C42.2 6 44 7.8 44 10
      C44 13 44 17 44 20 C44 23 44 27 44 30
      C44 32.2 42.2 34 40 34 C35 34 30 34 24 34
      C18 34 13 34 8 34 C5.8 34 4 32.2 4 30
      C4 27 4 23 4 20 C4 17 4 13 4 10
      C4 7.8 5.8 6 8 6 C13 6 18 6 24 6 Z`,
    rays: 'M4 24L4 24 M8 6L8 6 M24 6L24 6 M40 6L40 6 M44 24L44 24',
    base: 'M15 42L24 42 M24 34L24 42 M24 42L33 42',
  },
};

function ThemeWidget({ preview }: { preview: boolean }) {
  const preferences = useDesktopPreferences(false);
  const setPreference = useSetDesktopPreferences();
  const mode = themeMode(preferences.data?.theme);
  const shape = themeShapes[mode];
  const current = modes.findIndex((m) => m.id === mode);
  const next = modes[(current + 1) % modes.length];
  const disabled = preview || !preferences.isSuccess;
  return (
    <div className="theme-tile" data-mode={mode}>
      <Action
        label={'切换至' + next.label}
        disabled={disabled}
        onClick={() => void setPreference({ theme: next.id })}
      >
        <span className="theme-scene" aria-hidden>
          <svg
            viewBox="0 0 48 48"
            data-icon={mode}
            fill="none"
            stroke="currentColor"
            strokeWidth="3.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={shape.outline} />
            <path d={shape.rays} strokeWidth={mode === 'light' ? undefined : 0} />
            <path d={shape.base} strokeWidth={mode === 'dark' ? 0 : undefined} />
          </svg>
        </span>
        <span className="theme-current">{modes[current].label}</span>
      </Action>
      <div className="theme-switch" role="group" aria-label="界面主题">
        {modes.map(({ id, label, Icon }) => (
          <Button
            key={id}
            variant="ghost"
            isIconOnly
            title={label}
            aria-label={label}
            aria-pressed={id === mode}
            disabled={disabled}
            onClick={() => {
              if (id !== mode) void setPreference({ theme: id });
            }}
          >
            <Icon />
          </Button>
        ))}
      </div>
    </div>
  );
}
export function SystemWidget({
  id,
  item,
  update,
  open = () => {},
}: {
  id: string;
  item?: Widget;
  update?: (settings: Widget['settings']) => void;
  open?: () => void;
}) {
  const preview = !item;
  switch (id) {
    case 'clock':
    case 'dial':
      return <Clock dial={id === 'dial'} />;
    case 'compact-clock':
    case 'day-clock':
      return <MiniClock arc={id === 'day-clock'} />;
    case 'week':
    case 'date':
      return <DateTile week={id === 'week'} />;
    case 'remaining':
      return <Periods />;
    case 'year-heatmap':
      return <YearHeatmap />;
    case 'calendar':
      return <Month />;
    case 'day-progress':
    case 'year':
      return <Year daily={id === 'day-progress'} item={item} update={update} />;
    case 'quote':
      return <Verse preview={preview} />;
    case 'storage-chart':
    case 'storage':
    case 'database':
      return (
        <Storage chart={id === 'storage-chart'} database={id === 'database'} preview={preview} />
      );
    case 'sync-compact':
    case 'sync':
      return <Sync compact={id === 'sync-compact'} preview={preview} />;
    case 'protection':
      return <Protection preview={preview} />;
    case 'inbox-list':
    case 'notifications':
      return <Notices list={id === 'inbox-list'} preview={preview} open={open} />;
    case 'theme':
      return <ThemeWidget preview={preview} />;
    case 'text':
      return <TextWidget item={item} update={update} />;
    case 'photo':
      return <Photo item={item} update={update} />;
    default:
      return '组件不可用';
  }
}
