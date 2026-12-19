import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react';
import { useQuery } from '@tanstack/react-query';
import { File, Folder, RefreshCw } from 'lucide-react';
import {
  Button,
  Disclosure,
  Label,
  Meter,
  QueryError,
  SettingGroup,
  useReducedUiMotion,
} from '@islune/ui';
import { call } from '../../services/core';
import { StorageDigits } from '../../components/StorageDigits';
import '@islune/ui/recipes/pages-settings-storage.css';

export const storageAnalysisKey = ['data.storage-analysis'] as const;

export const categoryLabels = {
  database: '当前数据库',
  backups: '备份与快照',
  attachments: '附件文件',
  plugins: '插件文件',
  sync: '同步文件',
  cache: '应用缓存',
  webview: '界面运行数据',
  logs: '应用日志',
  settings: '应用设置',
  other: '其他',
};

type Category = keyof typeof categoryLabels;
interface Usage {
  bytes: number;
  fileCount: number;
}
interface Entry extends Usage {
  path: string;
  directory: boolean;
}
interface FolderCategory extends Usage {
  id: Category;
  entries: Entry[];
}
interface DatabaseUsage {
  pageSize: number;
  pageCount: number;
  tableBytes: number;
  indexBytes: number;
  freeBytes: number;
  internalBytes: number;
  plugins: { id: string; name: string; bytes: number }[];
}
export interface StorageReport {
  totalBytes: number;
  skippedEntries: number;
  scannedAt: string;
  categories: FolderCategory[];
  database: { Ok: DatabaseUsage } | { Err: { message: string } };
}

const integer = new Intl.NumberFormat('zh-CN');
const megabytes = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
function sizeNumber(value: number) {
  return value > 0 && value < 10_000 ? '<0.01' : megabytes.format(value / 1_000_000);
}
export function formatStorageSize(value: number) {
  return `${sizeNumber(value)} MB`;
}
function fraction(value: number, total: number) {
  return total > 0 ? value / total : 0;
}
function formatShare(value: number, total: number) {
  const share = fraction(value, total);
  return share && share < 0.001 ? '< 0.1%' : percent.format(share);
}

function useRevealInView<T extends Element>() {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.intersectionRatio < 0.6) return;
        setInView(true);
        observer.disconnect();
      },
      { threshold: 0.6 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, 'data-in-view': inView || undefined };
}

function RollingSize({ value }: { value: number }) {
  const reveal = useRevealInView<HTMLSpanElement>();
  const visible = reveal['data-in-view'];
  const ref = reveal.ref;
  const reducedMotion = useReducedUiMotion();
  const formatted = sizeNumber(value);
  const settled = useRef<string>(undefined);
  const [roll, setRoll] = useState<{ value: string; frames?: readonly string[] }>();

  useLayoutEffect(() => {
    if (!visible) return;
    if (reducedMotion) {
      settled.current = formatted;
      setRoll(undefined);
    } else if (!roll && settled.current !== formatted) {
      setRoll({
        value: formatted,
        frames: settled.current === undefined ? undefined : [settled.current, formatted],
      });
    }
  }, [formatted, reducedMotion, roll, visible]);

  useLayoutEffect(() => {
    if (!roll || reducedMotion || !ref.current) return;
    const animations = ref.current.getAnimations({ subtree: true });
    let active = true;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (!active) return;
      settled.current = roll.value;
      setRoll(undefined);
    });
    return () => {
      active = false;
    };
  }, [reducedMotion, ref, roll]);

  return (
    <span className="storage-rolling-size" {...reveal}>
      <span className="sr-only">{formatStorageSize(value)}</span>
      <StorageDigits value={roll?.value ?? formatted} frames={roll ? roll.frames : [formatted]} />
      <span className="storage-rolling-unit" aria-hidden="true">
        MB
      </span>
    </span>
  );
}

const donutCenter = 56;
const donutRadius = 44;
const donutWidth = 17;
const minimumDonutShare = 0.01;

function donutSlicePath(start: number, end: number) {
  const outer = donutRadius + donutWidth / 2;
  const inner = donutRadius - donutWidth / 2;
  const point = (radius: number, turn: number) => {
    const angle = turn * 2 * Math.PI;
    return `${donutCenter + radius * Math.sin(angle)} ${donutCenter - radius * Math.cos(angle)}`;
  };
  const largeArc = end - start > 0.5 ? 1 : 0;

  return [
    `M ${point(outer, start)}`,
    `A ${outer} ${outer} 0 ${largeArc} 1 ${point(outer, end)}`,
    `L ${point(inner, end)}`,
    `A ${inner} ${inner} 0 ${largeArc} 0 ${point(inner, start)}`,
    'Z',
  ].join(' ');
}

function Donut({
  categories,
  total,
  active,
  onHover,
}: {
  categories: FolderCategory[];
  total: number;
  active: Category | null;
  onHover: (id: Category | null) => void;
}) {
  const reveal = useRevealInView<SVGSVGElement>();
  const mask = useId();
  // Give small categories a visible arc, then normalize the weights to one turn.
  const slices = categories
    .filter(({ bytes }) => bytes > 0)
    .map((category) => ({ category, weight: Math.max(category.bytes, total * minimumDonutShare) }));
  const totalWeight = slices.reduce((sum, { weight }) => sum + weight, 0);
  let usedWeight = 0;
  return (
    <svg
      className="storage-donut"
      viewBox="0 0 112 112"
      aria-hidden="true"
      onPointerLeave={() => onHover(null)}
      {...reveal}
    >
      <defs>
        <mask id={mask}>
          <circle
            className="storage-donut-sweep"
            cx={donutCenter}
            cy={donutCenter}
            r={donutRadius}
            pathLength="1"
            fill="none"
            stroke="white"
            strokeWidth="22"
            strokeDasharray="1 1"
            transform="rotate(-90 56 56)"
          />
        </mask>
      </defs>
      <circle
        className="storage-donut-track"
        cx={donutCenter}
        cy={donutCenter}
        r={donutRadius}
        fill="none"
        strokeWidth={donutWidth}
      />
      <g mask={`url(#${mask})`}>
        {slices.map(({ category, weight }) => {
          const start = fraction(usedWeight, totalWeight);
          usedWeight += weight;
          const end = fraction(usedWeight, totalWeight);
          const sliceProps = {
            className: 'storage-donut-slice',
            'data-category': category.id,
            'data-dimmed': active !== null && active !== category.id ? '' : undefined,
            onPointerEnter: (event: PointerEvent<SVGElement>) => {
              if (event.pointerType !== 'touch') onHover(category.id);
            },
            onPointerLeave: () => onHover(null),
          };
          if (slices.length === 1) {
            return (
              <circle
                key={category.id}
                {...sliceProps}
                cx={donutCenter}
                cy={donutCenter}
                r={donutRadius}
                fill="none"
                stroke="var(--storage-color)"
                strokeWidth={donutWidth}
              />
            );
          }
          return (
            <path
              key={category.id}
              {...sliceProps}
              d={donutSlicePath(start, end)}
              fill="var(--storage-color)"
            />
          );
        })}
      </g>
    </svg>
  );
}

function FolderBreakdown({ report }: { report?: StorageReport }) {
  const totalBytes = report?.totalBytes ?? 0;
  const categories = report?.categories ?? [];
  const skippedEntries = report?.skippedEntries ?? 0;
  const [hovered, setHovered] = useState<Category | null>(null);
  const [focused, setFocused] = useState<Category | null>(null);
  const active = hovered ?? focused;
  return (
    <>
      <div className="storage-overview">
        <div className="storage-overview-total">
          <span>数据目录总大小</span>
          {report ? (
            <>
              <RollingSize value={totalBytes} />
              <time dateTime={report.scannedAt}>
                更新于 {dateTime.format(new Date(report.scannedAt))}
              </time>
            </>
          ) : (
            <strong className="storage-pending-value" role="status">
              正在计算…
            </strong>
          )}
        </div>
        <Donut
          key={report ? 'calculated' : 'pending'}
          categories={categories}
          total={totalBytes}
          active={active}
          onHover={setHovered}
        />
        {!report ? (
          <p className="storage-legend storage-pending">目录空间占比计算中…</p>
        ) : categories.length ? (
          <ul className="storage-legend" aria-label="目录空间占比">
            {categories.map(({ id, bytes }) => (
              <li
                key={id}
                data-category={id}
                data-active={active === id ? '' : undefined}
                onPointerEnter={(event) => {
                  if (bytes > 0 && event.pointerType !== 'touch') setHovered(id);
                }}
                onPointerLeave={() => setHovered(null)}
              >
                <span className="storage-dot" aria-hidden="true" />
                <span>
                  <strong>{categoryLabels[id]}</strong>
                  <span className="storage-legend-usage">
                    {formatStorageSize(bytes)} · {formatShare(bytes, totalBytes)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="storage-note">数据目录为空。</p>
        )}
      </div>
      {(!report || categories.length > 0) && (
        <section className="storage-file-details" aria-label="目录占用明细">
          <div className="storage-files-header">
            <h4>目录占用明细</h4>
            <span>文件大小</span>
          </div>
          {!report && <p className="storage-pending storage-details-pending">计算中…</p>}
          {categories.map(({ id, bytes, fileCount, entries }) => {
            const summary = (
              <>
                <span className="storage-file-label">
                  <span className="storage-dot" aria-hidden="true" />
                  <span>{categoryLabels[id]}</span>
                  <small>{integer.format(fileCount)} 个文件</small>
                </span>
                <span className="storage-file-size">{formatStorageSize(bytes)}</span>
              </>
            );
            return (
              <Disclosure
                key={id}
                className="storage-files-row"
                data-category={id}
                isDisabled={!entries.length}
              >
                <Disclosure.Heading>
                  <Disclosure.Trigger
                    className="storage-files-trigger"
                    onFocus={() => setFocused(bytes > 0 ? id : null)}
                    onBlur={() => setFocused(null)}
                  >
                    {summary}
                    <Disclosure.Indicator className="storage-chevron" />
                  </Disclosure.Trigger>
                </Disclosure.Heading>
                <Disclosure.Content>
                  <Disclosure.Body>
                    <ul className="storage-file-entries">
                      {entries.map((entry) => {
                        const Icon = entry.directory ? Folder : File;
                        return (
                          <li key={entry.path}>
                            <Icon size={14} aria-hidden="true" />
                            <span className="storage-file-path">{entry.path}</span>
                            {entry.directory && (
                              <small>{integer.format(entry.fileCount)} 个文件</small>
                            )}
                            <span className="storage-file-size">
                              {formatStorageSize(entry.bytes)}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </Disclosure.Body>
                </Disclosure.Content>
              </Disclosure>
            );
          })}
        </section>
      )}
      {skippedEntries > 0 && (
        <p className="storage-note">
          有 {integer.format(skippedEntries)} 项因权限、链接或文件类型未计入。
        </p>
      )}
    </>
  );
}

function StorageMeter({ label, bytes, total }: { label: string; bytes: number; total: number }) {
  const reveal = useRevealInView<HTMLDivElement>();
  const share = formatShare(bytes, total);
  return (
    <Meter
      className="storage-meter"
      size="sm"
      color="accent"
      maxValue={Math.max(total, 1)}
      value={bytes}
      valueLabel={`${formatStorageSize(bytes)}，占 ${share}`}
      {...reveal}
    >
      <Label>{label}</Label>
      <span className="storage-meter-value">
        {formatStorageSize(bytes)} <small>{share}</small>
      </span>
      <Meter.Track>
        <Meter.Fill />
      </Meter.Track>
    </Meter>
  );
}

function DatabaseBreakdown({ usage }: { usage?: DatabaseUsage }) {
  const total = usage ? usage.pageSize * usage.pageCount : 0;
  const plugins = usage?.plugins ?? [];
  const meters = [
    ['表数据', 'tableBytes'],
    ['索引', 'indexBytes'],
    ['可复用空闲页', 'freeBytes'],
    ['SQLite 管理页', 'internalBytes'],
  ] as const;
  return (
    <>
      <div className="storage-db-overview">
        {usage ? (
          <>
            <RollingSize value={total} />
            <span>
              {integer.format(usage.pageCount)} 页 · 每页 {formatStorageSize(usage.pageSize)}
            </span>
          </>
        ) : (
          <strong className="storage-pending-value">正在计算…</strong>
        )}
      </div>
      <div className="storage-meters">
        {meters.map(([label, key]) =>
          usage ? (
            <StorageMeter key={key} label={label} bytes={usage[key]} total={total} />
          ) : (
            <div key={key} className="storage-meter-pending">
              <span>{label}</span>
              <span className="storage-pending">计算中…</span>
            </div>
          ),
        )}
      </div>
      <Disclosure className="storage-plugin-details" isDisabled={!plugins.length}>
        <Disclosure.Heading>
          <Disclosure.Trigger className="storage-files-trigger">
            <span className="storage-file-label">
              插件占用{' '}
              <small>{usage ? `${integer.format(plugins.length)} 个插件` : '计算中…'}</small>
            </span>
            <Disclosure.Indicator className="storage-chevron" />
          </Disclosure.Trigger>
        </Disclosure.Heading>
        <Disclosure.Content>
          <Disclosure.Body>
            <table className="storage-plugin-table" aria-label="插件数据库占用">
              <thead>
                <tr>
                  <th scope="col">插件</th>
                  <th scope="col">占用</th>
                </tr>
              </thead>
              <tbody>
                {plugins.map((plugin) => (
                  <tr key={plugin.id}>
                    <th scope="row">{plugin.name}</th>
                    <td>{formatStorageSize(plugin.bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Disclosure.Body>
        </Disclosure.Content>
      </Disclosure>
    </>
  );
}

export function StorageAnalysis() {
  const reducedMotion = useReducedUiMotion();
  const [spinning, setSpinning] = useState(false);
  const report = useQuery({
    queryKey: storageAnalysisKey,
    queryFn: () => call<StorageReport>('data_storage_analysis'),
    refetchOnWindowFocus: false,
    retry: false,
  });
  const database = report.data?.database;
  const refreshDisabled = report.isFetching || spinning;
  useEffect(() => {
    if (reducedMotion) setSpinning(false);
  }, [reducedMotion]);
  function refresh() {
    if (refreshDisabled) return;
    setSpinning(!reducedMotion);
    void report.refetch({ cancelRefetch: false });
  }
  return (
    <SettingGroup
      id="setting-storage-analysis"
      title="存储分析"
      panel={false}
      action={
        <Button
          variant="outline"
          disabled={refreshDisabled}
          aria-label={report.isRefetching || spinning ? '正在刷新' : '刷新'}
          onClick={refresh}
        >
          <RefreshCw
            size={14}
            aria-hidden="true"
            className={spinning && !reducedMotion ? 'spin' : undefined}
            onAnimationIteration={() => {
              if (!report.isFetching) setSpinning(false);
            }}
          />
          刷新
        </Button>
      }
    >
      <section
        className="setting-group-panel setting-group-panel-padded"
        aria-labelledby="storage-overall-heading"
      >
        <h4 className="storage-card-title" id="storage-overall-heading">
          总体存储
        </h4>
        {(report.data || report.isPending) && <FolderBreakdown report={report.data} />}
        {report.error && (
          <p className="storage-error" role="status">
            {report.error.message}
          </p>
        )}
      </section>
      <section
        id={report.isPending ? undefined : 'setting-database-usage'}
        className="setting-group-panel setting-group-panel-padded"
        aria-labelledby="storage-database-heading"
      >
        <h4 className="storage-card-title" id="storage-database-heading">
          数据库存储
        </h4>
        {report.isPending ? (
          <DatabaseBreakdown />
        ) : database ? (
          'Ok' in database ? (
            <DatabaseBreakdown usage={database.Ok} />
          ) : (
            <QueryError
              retryVariant="outline"
              error={new Error(database.Err.message)}
              retry={refresh}
            />
          )
        ) : (
          <p className="storage-error">暂时无法读取数据库占用。</p>
        )}
      </section>
    </SettingGroup>
  );
}
