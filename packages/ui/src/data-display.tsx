import { ProgressBar, Label } from '@heroui/react';
const string = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback);
export interface ChartProps {
  values?: number[];
  labels?: string[];
  chartType?: 'bar' | 'line' | 'donut';
}
export function Chart(props: ChartProps) {
  const values = Array.isArray(props.values)
    ? props.values
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
        .slice(0, 256)
    : [];
  const labels = Array.isArray(props.labels) ? props.labels.map((value) => string(value)) : [];
  if (!values.length) return <p className="muted">暂无图表数据</p>;
  const low = Math.min(0, ...values);
  const high = Math.max(1, ...values);
  const range = high - low;
  const y = (value: number) => 110 - ((value - low) / range) * 100;
  const summary = values
    .map((value, index) => `${labels[index] ?? index + 1}: ${value}`)
    .join('，');
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  let offset = 0;
  return (
    <figure className="plugin-ui-chart">
      <svg viewBox="0 0 240 128" role="img" aria-label={summary}>
        <title>{summary}</title>
        {props.chartType === 'donut' ? (
          <g transform="translate(120 64) rotate(-90)">
            <circle r="42" fill="none" stroke="var(--border)" strokeWidth="16" />
            {values.map((value, index) => {
              const fraction = total ? Math.max(0, value) / total : 0;
              const start = offset;
              offset += fraction;
              return (
                <circle
                  key={index}
                  r="42"
                  pathLength="1"
                  fill="none"
                  stroke={`hsl(${210 + index * 47} 42% 58%)`}
                  strokeWidth="16"
                  strokeDasharray={`${fraction} ${1 - fraction}`}
                  strokeDashoffset={-start}
                />
              );
            })}
          </g>
        ) : props.chartType === 'line' ? (
          <polyline
            points={values
              .map(
                (value, index) =>
                  `${12 + (index / Math.max(1, values.length - 1)) * 216},${y(value)}`,
              )
              .join(' ')}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
        ) : (
          values.map((value, index) => (
            <rect
              key={index}
              x={12 + (index / values.length) * 216}
              y={Math.min(y(value), y(0))}
              width={Math.max(0.5, 216 / values.length - 5)}
              height={Math.max(0.5, Math.abs(y(value) - y(0)))}
              rx="2"
              fill="var(--accent)"
              opacity=".75"
            />
          ))
        )}
      </svg>
      <figcaption>
        {values.slice(0, 8).map((value, index) => (
          <span key={index}>
            {labels[index] ?? index + 1}
            <strong>{value}</strong>
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

export interface ProgressProps {
  value?: number;
  max?: number;
  label?: string;
}
export function Progress({ value = 0, max = 100, label }: ProgressProps) {
  const limit = Math.max(1, max);
  const current = Math.max(0, Math.min(limit, value));
  return (
    <ProgressBar
      className="plugin-ui-progress"
      value={current}
      maxValue={limit}
      aria-label={label || '进度'}
    >
      {label && <Label>{label}</Label>}
      <ProgressBar.Track>
        <ProgressBar.Fill />
      </ProgressBar.Track>
      <ProgressBar.Output />
    </ProgressBar>
  );
}
